/**
 * Quality and freshness ranking for external search results.
 *
 * Profile relevance answers "is this the right role?". It does not answer
 * "is this a real, fresh, directly applicable listing?" This module adds the
 * second signal so stale posts and search/listing pages do not outrank a
 * recent direct job with the same title match.
 */
import { classifyJobUrl } from "./job-flags.ts";

export interface RankableSearchJob {
  title?: string | null;
  company?: string | null;
  apply_url?: string | null;
  source_url?: string | null;
  source_platform?: string | null;
  relevance_score?: number | null;
  /** Relevance to the user's search query; preferred over profile relevance. */
  query_relevance_score?: number | null;
  posted_age_days?: number | null;
  stale?: boolean | null;
  salary_min?: number | null;
  salary_max?: number | null;
}

const LISTING_TITLE_PATTERNS = [
  /^\d[\d,+\s]*(?:jobs?|results?|vacancies|openings)\b/i,
  /\b(?:job search|jobs in|vacancies in|careers in)\b/i,
  /\b(?:\d[\d,+]+\s+)?(?:linkedin|indeed|bayt|naukrigulf|glassdoor)\s+(?:jobs?|vacancies)\b/i,
];

/** True for search/listing pages that should never be shown as a job. */
export function isLikelyListingJob(job: RankableSearchJob): boolean {
  const url = String(job.apply_url || job.source_url || "").trim();
  if (classifyJobUrl(url).isListing) return true;

  const title = String(job.title || "").trim();
  if (LISTING_TITLE_PATTERNS.some((pattern) => pattern.test(title))) return true;

  const company = String(job.company || "").trim().toLowerCase();
  if (
    ["linkedin", "indeed", "glassdoor", "bayt", "naukrigulf"].includes(company) &&
    /\b(jobs?|vacancies|openings|search)\b/i.test(title)
  ) {
    return true;
  }
  return false;
}

/**
 * Combined rank: profile relevance (or a neutral 50) plus freshness, salary
 * transparency, source quality and a direct-listing bonus.
 */
export function computeSearchRank(job: RankableSearchJob): number {
  const base = job.query_relevance_score != null && Number.isFinite(Number(job.query_relevance_score))
    ? Number(job.query_relevance_score)
    : Number.isFinite(Number(job.relevance_score))
      ? Number(job.relevance_score)
      : 50;
  let rank = base;
  const age = job.posted_age_days;
  if (typeof age === "number" && Number.isFinite(age)) {
    if (age <= 7) rank += 12;
    else if (age <= 30) rank += 6;
    else if (age > 60) rank -= 8;
  }
  if (job.stale) rank -= 15;
  if (job.salary_min != null || job.salary_max != null) rank += 3;
  if (job.source_platform === "linkedin") rank += 2;
  if (job.apply_url && !classifyJobUrl(job.apply_url).isListing) rank += 2;
  return Math.round(rank * 10) / 10;
}

/** Rank a mixed-source result set, best first. */
export function rankSearchJobs<T extends RankableSearchJob>(jobs: T[]): Array<T & { search_rank: number }> {
  return jobs
    .filter((job) => !isLikelyListingJob(job))
    .map((job) => ({ ...job, search_rank: computeSearchRank(job) }))
    .sort((a, b) => b.search_rank - a.search_rank);
}
