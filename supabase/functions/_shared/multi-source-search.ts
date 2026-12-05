/**
 * Multi-source Qatar job search orchestrator.
 *
 * Runs LinkedIn, Indeed, Bayt.com, and GulfTalent in parallel.
 * Each source is wrapped in a 12-second timeout - if one hangs or
 * fails, the others still return results.
 *
 * Profile awareness:
 *   - All sources (not just LinkedIn) expand the keyword into up to 4 title
 *     variants derived from the user's profile (desired titles + headline).
 *   - All sources score every result against the profile using
 *     scoreLinkedInJobAgainstProfile (a generic scorer over title/company/
 *     location/description). Results below the relevance threshold are
 *     dropped when a profile is present; remaining results are ranked by score.
 *
 * Deduplication:
 *   1. Exact URL match (after stripping tracking query params)
 *   2. Normalized title + company fingerprint
 */

import {
  fetchProfileAwareLinkedInSearch,
  scoreLinkedInJobAgainstProfile,
  type LinkedInProfileContext,
} from "./linkedin-profile-search.ts";
import { searchIndeedQatar } from "./indeed-search.ts";
import { searchBaytQatar } from "./bayt-search.ts";
import { searchGulfTalent } from "./gulftalent-search.ts";
import { searchNaukrigulf } from "./naukrigulf-search.ts";
import { searchQatarLiving } from "./qatarliving-search.ts";
import { searchTanqeeb } from "./tanqeeb-search.ts";
import { canonicalJobUrl, jobFingerprintKey, normalizeCompanyForFingerprint, normalizeTitleForFingerprint } from "./job-fingerprint.ts";
import { normalizeSalary } from "./salary-normalizer.ts";
import { normalizeJobDates } from "./date-normalizer.ts";
import { normalizeMultilingualText, queryVariants } from "./job-synonyms.ts";
import { buildSearchQueryPlan, expandBoardKeywords } from "./search-query.ts";
import { isLikelyListingJob, rankSearchJobs } from "./search-ranking.ts";
import { scoreJobSearchRelevance } from "./search-relevance.ts";

export type JobSource = "linkedin" | "indeed" | "bayt" | "gulftalent" | "naukrigulf" | "qatarliving" | "tanqeeb";

/**
 * Sources that block datacenter traffic outright and therefore return nothing
 * from an edge function: Indeed answers HTTP 403 on both its RSS and HTML
 * endpoints, and Bayt.com serves a Cloudflare challenge. They stay wired up so
 * they can be re-enabled if a proxy/rendering service is put in front of them,
 * but they are OFF by default — querying them only burns the 12s timeout and
 * yields zero jobs. Naukrigulf replaces them as the primary non-LinkedIn source.
 */
export const BLOCKED_SOURCES: JobSource[] = ["indeed", "bayt"];

export interface MultiSourceJob {
  title: string;
  company: string;
  location: string;
  apply_url: string;
  source_url?: string;
  description?: string;
  source_created_at: string | null;
  source_platform: JobSource | string;
  linkedin_job_id?: string | null;
  external_id?: string | null;
  remote_type: string;
  employment_type: string;
  seniority_level: string;
  normalization_status: "valid" | "incomplete";
  relevance_score?: number;
  /** Score against every title on the candidate's profile. */
  profile_relevance_score?: number;
  salary_min?: number | null;
  salary_max?: number | null;
  salary_currency?: string | null;
  fingerprint?: string;
  posted_age_days?: number | null;
  stale?: boolean;
  /** Composite quality/freshness rank used to order mixed-source results. */
  search_rank?: number;
  raw_data?: any;
}

const EXTERNAL_VARIANT_LIMIT = 4;          // title variants used for scoring
const BOARD_VARIANT_LIMIT = 6;             // broader discovery keywords per board
const EXTERNAL_RELEVANCE_THRESHOLD = 20;   // min score to keep when profile exists
const EXTERNAL_NEARBY_WINDOW = 15;         // allow adjacent roles just below the main threshold
const EXTERNAL_NEARBY_LIMIT = 5;           // cap the extra nearby results we retain
const PROFILE_TITLE_STOPWORDS = new Set(["senior", "junior", "lead", "chief", "head", "sr", "jr"]);

/**
 * Title-only match against the candidate's desired titles. Unlike the full
 * profile score, this ignores location, skills and broad role families, so an
 * unrelated "HSE Manager" cannot ride the "manager" family into the results.
 */
function profileTitleCoverage(title: string, desiredTitles: string[]): number {
  const jobTitle = normalizeMultilingualText(title);
  if (!jobTitle) return 0;
  let best = 0;
  for (const desired of desiredTitles) {
    const target = normalizeMultilingualText(desired);
    if (!target) continue;
    if (jobTitle === target || jobTitle.includes(target) || target.includes(jobTitle)) {
      best = Math.max(best, 100);
      continue;
    }
    const tokens = target.split(" ").filter((token) => token.length >= 2 && !PROFILE_TITLE_STOPWORDS.has(token));
    if (tokens.length === 0) continue;
    const jobTokens = jobTitle.split(" ");
    const hits = tokens.filter((token) => jobTokens.some((word) => word === token || word.startsWith(token))).length;
    // Partial coverage lets a "Business Development Manager" ride a
    // "Business Development Assistant" search. Require every title word
    // instead; genuine variants are already covered by the query plan.
    best = Math.max(best, hits === tokens.length ? 60 : 0);
  }
  return best;
}

function cleanUrl(url: string): string {
  if (!url) return "";
  try {
    const u = new URL(url);
    for (const p of ["jk", "fccid", "vjs", "tk", "from", "referer", "trk", "trkInfo", "utm_source", "utm_medium", "utm_campaign"]) {
      u.searchParams.delete(p);
    }
    return u.origin + u.pathname;
  } catch {
    return url.split("?")[0];
  }
}

function deduplicate(jobs: MultiSourceJob[]): MultiSourceJob[] {
  const seenUrl = new Set<string>();
  const seenFp = new Set<string>();
  const result: MultiSourceJob[] = [];

  // Sort by the composite rank first so the best copy wins on dedupe.
  const sorted = [...jobs].sort(
    (a, b) => (b.search_rank ?? b.relevance_score ?? 0) - (a.search_rank ?? a.relevance_score ?? 0)
  );

  for (const job of sorted) {
    const url = canonicalJobUrl(job.apply_url || job.source_url || "") || cleanUrl(job.apply_url || job.source_url || "");
    // City-aware fingerprint; fall back to title+company when company is
    // missing so those listings still get some duplicate protection.
    const fp =
      jobFingerprintKey(job) ||
      `${normalizeTitleForFingerprint(job.title)}|${normalizeCompanyForFingerprint(job.company)}`;

    if (url && seenUrl.has(url)) continue;
    if (fp && seenFp.has(fp)) continue;

    if (url) seenUrl.add(url);
    if (fp) seenFp.add(fp);
    result.push(job);
  }

  return result;
}

async function withTimeout<T>(
  promise: Promise<T[]>,
  source: string,
  timeoutMs = 12_000
): Promise<T[]> {
  const timer = new Promise<T[]>((resolve) =>
    setTimeout(() => {
      console.warn(`[MultiSource] ${source} timed out after ${timeoutMs}ms`);
      resolve([]);
    }, timeoutMs)
  );
  try {
    return await Promise.race([promise, timer]);
  } catch (err: any) {
    console.error(`[MultiSource] ${source} threw: ${err.message}`);
    return [];
  }
}

/**
 * Build the list of keyword variants to use for external sources.
 * Without a profile: just the raw keyword.
 * With a profile:   top-N title variants derived from desiredTitles/headline/keyword.
 */
function buildExternalVariants(
  keywords: string,
  profile?: LinkedInProfileContext | null,
  location?: string
): string[] {
  // Query-first expansion: a specific search should not be hijacked by every
  // title in a long profile. Profile titles are only added when they are
  // genuinely related to the query.
  const plan = buildSearchQueryPlan(keywords, {
    profileTitles: profile?.desiredTitles,
    limit: EXTERNAL_VARIANT_LIMIT,
    location,
  });
  return plan.variants.length > 0 ? plan.variants : queryVariants(keywords);
}

/**
 * Score + filter + rank an external-source result set against the profile.
 * When no profile is present, returns the input unchanged (no filtering).
 */
export function rankExternalAgainstProfile(
  jobs: MultiSourceJob[],
  profile?: LinkedInProfileContext | null
): MultiSourceJob[] {
  if (!profile) return jobs;
  const scored = jobs.map((j) => ({
    ...j,
    relevance_score: scoreLinkedInJobAgainstProfile(j as unknown as Record<string, unknown>, profile),
  }));
  const ranked = [...scored].sort((a, b) => (b.relevance_score ?? 0) - (a.relevance_score ?? 0));
  const kept = ranked.filter((j) => (j.relevance_score ?? 0) >= EXTERNAL_RELEVANCE_THRESHOLD);
  const nearbyFloor = Math.max(5, EXTERNAL_RELEVANCE_THRESHOLD - EXTERNAL_NEARBY_WINDOW);
  const nearby = ranked
    .filter((j) => (j.relevance_score ?? 0) < EXTERNAL_RELEVANCE_THRESHOLD && (j.relevance_score ?? 0) >= nearbyFloor)
    .slice(0, EXTERNAL_NEARBY_LIMIT);

  // Keep the best matches, but also retain a small nearby bucket so adjacent role
  // titles do not disappear when a few stronger matches exist.
  const merged = deduplicate(kept.length > 0 ? [...kept, ...nearby] : ranked);
  return merged;
}

async function fetchLinkedIn(
  keywords: string,
  location: string,
  limit: number,
  profile?: LinkedInProfileContext | null
): Promise<MultiSourceJob[]> {
  const { jobs } = await fetchProfileAwareLinkedInSearch({ keywords, location, limit, profile, pages: 5 });
  // Kept here rather than in the caller so every LinkedIn search collects
  // several guest-API pages instead of only the first ten cards.
  return jobs.map((job) => {
    const dates = normalizeJobDates({
      source_created_at: (job as any).source_created_at,
      posted_at: (job as any).posted_at,
    });
    const salary = normalizeSalary({
      salary_min: (job as any).salary_min,
      salary_max: (job as any).salary_max,
      salary_currency: (job as any).salary_currency,
      description: (job as any).description,
      title: (job as any).title,
    });
    const mapped: MultiSourceJob = {
      ...(job as any),
      source_platform: "linkedin" as JobSource,
      source_created_at: dates.posted_at,
      remote_type: String((job as any).remote_type || "unknown"),
      employment_type: String((job as any).employment_type || "full-time"),
      seniority_level: String((job as any).seniority_level || ""),
      normalization_status: "incomplete" as const,
      relevance_score: profile ? scoreLinkedInJobAgainstProfile(job, profile) : undefined,
      salary_min: salary?.min ?? null,
      salary_max: salary?.max ?? null,
      salary_currency: salary?.currency ?? null,
      fingerprint: jobFingerprintKey(job),
      posted_age_days: dates.age_days,
      stale: dates.stale,
    };
    return mapped;
  }).filter((job) => !isLikelyListingJob(job));
}

/** The shape every external (non-LinkedIn) source returns. */
interface ExternalSourceJob {
  title: string;
  company: string;
  location: string;
  apply_url: string;
  description: string;
  source_created_at: string | null;
  external_id: string | null;
}

/**
 * Run one external source across the profile's keyword variants, normalize the
 * results into MultiSourceJob, then score/rank them against the profile.
 * Every external source shares this shape, so they all route through here.
 */
async function fetchExternalSource(
  source: JobSource,
  search: (variant: string, perVariant: number) => Promise<ExternalSourceJob[]>,
  variants: string[],
  limit: number,
  profile?: LinkedInProfileContext | null,
  maxVariants = EXTERNAL_VARIANT_LIMIT
): Promise<MultiSourceJob[]> {
  const selectedVariants = variants.slice(0, maxVariants);
  const perVariant = Math.max(5, Math.ceil(limit / Math.max(1, selectedVariants.length)));
  const all: MultiSourceJob[] = [];

  for (const variant of selectedVariants) {
    try {
      const jobs = await search(variant, perVariant);
      for (const j of jobs) {
        if (isLikelyListingJob(j)) continue;
        const dates = normalizeJobDates({ source_created_at: j.source_created_at });
        const salary = normalizeSalary({ description: j.description, title: j.title });
        const fingerprint = jobFingerprintKey({
          title: j.title,
          company: j.company,
          location: j.location,
          apply_url: j.apply_url,
        });
        all.push({
          title: j.title,
          company: j.company,
          location: j.location,
          apply_url: j.apply_url,
          description: j.description,
          source_created_at: dates.posted_at,
          source_platform: source,
          linkedin_job_id: null,
          external_id: j.external_id,
          remote_type: "unknown",
          employment_type: "full-time",
          seniority_level: "",
          normalization_status: "incomplete" as const,
          salary_min: salary?.min ?? null,
          salary_max: salary?.max ?? null,
          salary_currency: salary?.currency ?? null,
          fingerprint,
          posted_age_days: dates.age_days,
          stale: dates.stale,
          raw_data: { source, search_variant: variant },
        });
      }
    } catch (err: any) {
      console.warn(`[${source}] variant "${variant}" failed: ${err?.message || err}`);
    }
  }

  return rankExternalAgainstProfile(all, profile).slice(0, limit);
}

export interface MultiSourceSearchOptions {
  keywords: string;
  location?: string;
  limit?: number;
  perSourceLimit?: number;
  sources?: {
    linkedin?: boolean;
    indeed?: boolean;
    bayt?: boolean;
    gulftalent?: boolean;
    naukrigulf?: boolean;
    qatarliving?: boolean;
    tanqeeb?: boolean;
  };
  profile?: LinkedInProfileContext | null;
}

export interface MultiSourceSearchResult {
  jobs: MultiSourceJob[];
  counts: Record<JobSource | string, number>;
  total: number;
  query_variants: string[];
  sources_queried: string[];
  sources_with_results: string[];
  /** Queried sources that returned nothing, so callers can surface it in the UI. */
  sources_without_results: string[];
  /** Sources skipped because they block datacenter traffic. */
  sources_unavailable: string[];
  profile_applied: boolean;
}

export async function searchAllSources(
  opts: MultiSourceSearchOptions
): Promise<MultiSourceSearchResult> {
  const {
    keywords,
    location = "Qatar",
    limit = 50,
    perSourceLimit = 25,
    sources = {},
    profile = null,
  } = opts;

  // Blocked sources stay off unless a caller explicitly opts in; everything
  // else defaults on.
  const isEnabled = (source: JobSource): boolean => {
    const explicit = sources[source as keyof typeof sources];
    if (typeof explicit === "boolean") return explicit;
    return !BLOCKED_SOURCES.includes(source);
  };

  const profileApplied = !!profile;
  const externalVariants = buildExternalVariants(keywords, profile, location);
  // Naukrigulf is a literal keyword engine: full multi-word titles often match
  // only a handful of ads, while its broader role keywords surface many more
  // relevant listings. Final relevance still scores against externalVariants.
  const boardVariants = [
    ...new Set([...externalVariants, ...expandBoardKeywords(keywords, 4)]),
  ].slice(0, BOARD_VARIANT_LIMIT);
  console.log(
    `[MultiSource] Searching "${keywords}" | location="${location}" | profile=${profileApplied} | sources=${JSON.stringify(sources)}`
  );
  console.log(`[MultiSource] Query variants: ${JSON.stringify(externalVariants)}`);

  const fetches: Promise<{ source: string; jobs: MultiSourceJob[] }>[] = [];

  const queueExternal = (
    source: JobSource,
    search: (variant: string, perVariant: number) => Promise<ExternalSourceJob[]>,
    opts: { maxVariants?: number; timeoutMs?: number; variants?: string[] } = {}
  ) => {
    if (!isEnabled(source)) return;
    fetches.push(
      withTimeout(
        fetchExternalSource(source, search, opts.variants || externalVariants, perSourceLimit, profile, opts.maxVariants),
        source,
        opts.timeoutMs
      ).then((jobs) => ({ source, jobs }))
    );
  };

  if (isEnabled("linkedin")) {
    fetches.push(
      withTimeout(fetchLinkedIn(keywords, location, perSourceLimit, profile), "LinkedIn").then(
        (jobs) => ({ source: "linkedin", jobs })
      )
    );
  }
  queueExternal(
    "naukrigulf",
    (variant) => searchNaukrigulf(variant, location, 25),
    { variants: boardVariants, maxVariants: boardVariants.length, timeoutMs: 20_000 },
  );
  queueExternal("gulftalent", (variant, perVariant) => searchGulfTalent(variant, perVariant));
  // Local Qatari boards. Qatar Living is server-rendered and reliable; Tanqeeb
  // fails fast when its WAF blocks datacenter IPs (see tanqeeb-search.ts).
  // Local boards use the primary keyword only: each Qatar Living fetch may go
  // through Firecrawl's stealth proxy, so extra variants would multiply cost
  // and latency without improving a server-side keyword search.
  queueExternal("qatarliving", (variant, perVariant) => searchQatarLiving(variant, perVariant), {
    maxVariants: 1,
    timeoutMs: 20_000,
  });
  queueExternal("tanqeeb", (variant, perVariant) => searchTanqeeb(variant, perVariant), {
    maxVariants: 1,
    timeoutMs: 15_000,
  });
  queueExternal("indeed", (variant, perVariant) =>
    searchIndeedQatar(variant, location, perVariant)
  );
  queueExternal("bayt", (variant, perVariant) => searchBaytQatar(variant, perVariant));

  const settled = await Promise.all(fetches);

  const counts: Record<string, number> = {};
  const allJobs: MultiSourceJob[] = [];
  const sourcesQueried: string[] = [];
  const sourcesWithResults: string[] = [];

  const sourcesWithoutResults: string[] = [];

  for (const { source, jobs } of settled) {
    sourcesQueried.push(source);
    counts[source] = jobs.length;
    if (jobs.length > 0) sourcesWithResults.push(source);
    else sourcesWithoutResults.push(source);
    allJobs.push(...jobs);
  }

  const sourcesUnavailable = BLOCKED_SOURCES.filter((source) => !isEnabled(source));

  console.log(
    `[MultiSource] Raw counts: ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(", ")}`
  );

  // Final quality/freshness rank + dedupe + slice. Ranking before dedupe lets
  // the better copy of a duplicate win (fresh direct listing over stale copy).
  // First require a real query match: external boards sometimes return loosely
  // related roles (e.g. "Personal Assistant" for "personal trainer").
  const queryScoredJobs = allJobs
    .map((job) => {
      let bestScore = 0;
      for (const variant of externalVariants) {
        const relevance = scoreJobSearchRelevance(job, variant);
        if (relevance.matched && relevance.score > bestScore) bestScore = relevance.score;
      }
      // A profile-wide search often surfaces a strong match for another
      // desired title (e.g. "Financial Analyst" during a "Finance Officer"
      // search). Keep those, but rank them below direct query matches and
      // require near-exact title coverage against a saved desired title.
      const profileScore = profile ? scoreLinkedInJobAgainstProfile(job, profile) : 0;
      const titleCoverage = profile ? profileTitleCoverage(job.title, profile.desiredTitles) : 0;
      const fallbackScore = bestScore === 0 && titleCoverage >= 40
        ? Math.round(titleCoverage * 0.6)
        : 0;
      return {
        ...job,
        query_relevance_score: bestScore || fallbackScore,
        profile_relevance_score: profileScore,
      };
    })
    .filter((job) => job.query_relevance_score > 0);
  console.log(`[MultiSource] Query-relevant jobs: ${queryScoredJobs.length}/${allJobs.length}`);

  const rankedJobs = rankSearchJobs(queryScoredJobs);
  const deduped = deduplicate(rankedJobs);
  const finalJobs = deduped.slice(0, limit);

  console.log(
    `[MultiSource] After dedup: ${finalJobs.length} jobs (from ${allJobs.length} raw, ${queryScoredJobs.length} query-relevant, profile_applied=${profileApplied})`
  );

  return {
    jobs: finalJobs,
    counts,
    total: finalJobs.length,
    query_variants: externalVariants,
    sources_queried: sourcesQueried,
    sources_with_results: sourcesWithResults,
    sources_without_results: sourcesWithoutResults,
    sources_unavailable: sourcesUnavailable,
    profile_applied: profileApplied,
  };
}
