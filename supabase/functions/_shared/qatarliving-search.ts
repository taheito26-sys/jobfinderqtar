/**
 * Qatar Living Jobs — HTML scraper.
 *
 * The jobs board (https://www.qatarliving.com/en/jobs) is a Next.js app but its
 * search results are server-rendered, so no headless browser is needed:
 *
 *   https://www.qatarliving.com/en/jobs/jobs/list?q=<keywords>&limit=<n>
 *
 * (The old `search=` parameter now renders an empty client-side shell; `q`
 * is the parameter the site's own search box writes, `page` paginates and
 * `limit` sets the page size — 48 returns every result in one response.)
 *
 * Each result card starts with `data-ad-type="job"` and carries:
 *   - data-job-id="<uuid>"
 *   - <a href="/en/jobs/jobs/profile/<slug>">
 *   - <h3>Title</h3>
 *   - <p title="Company">Company</p>
 *   - <span>Doha, Qatar</span>
 *   - Senior Level / Full-Time / On-Site / "3 hours ago"
 *
 * Detail pages expose a schema.org JobPosting JSON-LD block with the full
 * description, company, location, datePosted and salary, which the scraper
 * function parses deterministically (no AI key needed).
 */

import { decodeHtmlEntities, stripHtmlTags } from "./rss-parser.ts";
import { firecrawlHtml, isBotChallenge } from "./firecrawl-scrape.ts";
import { normalizeSalary } from "./salary-normalizer.ts";

export interface QatarLivingJob {
  title: string;
  company: string;
  location: string;
  apply_url: string;
  description: string;
  source_created_at: string | null;
  source_platform: "qatarliving";
  external_id: string | null;
  remote_type: string;
  employment_type: string;
  seniority_level: string;
  salary_min?: number | null;
  salary_max?: number | null;
  salary_currency?: string | null;
}

const BASE = "https://www.qatarliving.com";
const SEARCH_PATH = "/en/jobs/jobs/list";

/**
 * Public search API behind the jobs board's search box (observed live on
 * 2026-12-10). Unlike the HTML pages this host is NOT behind the Cloudflare
 * challenge, so the edge runtime can call it directly. It returns the full
 * job record — description HTML, salary bounds, city/country, employment
 * type, career level, work arrangement and timestamps.
 *
 *   GET /companies/getIndexedCorporateJobs?page=1&limit=48&search=<kw>
 *       &type=corporate&allJobs=true&sortOrder=default
 */
const API_URL = "https://qlj-new-bo-prod.qatarliving.com/companies/getIndexedCorporateJobs";

const API_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  "Origin": BASE,
  "Referer": `${BASE}${SEARCH_PATH}`,
};

const HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept":
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
  "Upgrade-Insecure-Requests": "1",
};

function clean(value: string): string {
  return decodeHtmlEntities(stripHtmlTags(value || ""))
    .replace(/\s+/g, " ")
    .trim();
}

/** Parse "3 hours ago" / "2 days ago" / "Just now" / "Yesterday" into ISO. */
export function parseQatarLivingRelativeDate(text: string, now = new Date()): string | null {
  const value = clean(text).toLowerCase();
  if (!value) return null;
  if (/just now|today|few seconds/.test(value)) return now.toISOString();
  if (/yesterday/.test(value)) return new Date(now.getTime() - 86_400_000).toISOString();

  const m = value.match(/(\d+|an?)\s*(minute|hour|day|week|month)s?\s+ago/);
  if (!m) return null;

  const amount = /^an?$/i.test(m[1]) ? 1 : Number(m[1]);
  if (!Number.isFinite(amount)) return null;
  const unitMs: Record<string, number> = {
    minute: 60_000,
    hour: 3_600_000,
    day: 86_400_000,
    week: 7 * 86_400_000,
    month: 30 * 86_400_000,
  };
  return new Date(now.getTime() - amount * (unitMs[m[2]] || 0)).toISOString();
}

function parseEmploymentType(text: string): string {
  const m = text.match(/\b(full[- ]?time|part[- ]?time|contract|temporary|internship|freelance)\b/i);
  if (!m) return "full-time";
  return m[1].toLowerCase().replace(/\s+/g, "-").replace("fulltime", "full-time").replace("parttime", "part-time");
}

function parseRemoteType(text: string): string {
  if (/\bremote\b/i.test(text)) return "remote";
  if (/\bhybrid\b/i.test(text)) return "hybrid";
  if (/\bon[- ]?site\b/i.test(text)) return "onsite";
  return "unknown";
}

function parseSeniority(text: string): string {
  const m = text.match(/\b(senior level|mid level|junior|entry level|manager|director|executive|lead)\b/i);
  return m ? m[1] : "";
}

/** Parse one card chunk. */
function parseCard(chunk: string, now?: Date, hrefOverride?: string): QatarLivingJob | null {
  // Direct fetches return relative hrefs; Firecrawl's rendered HTML rewrites
  // them to absolute URLs, so accept both and normalise back to a path.
  const hrefRaw = hrefOverride ||
    chunk.match(/href="((?:https?:\/\/[^"]+)?\/en\/jobs\/jobs\/profile\/[^"?#]+)"/i)?.[1];
  if (!hrefRaw) return null;
  const href = hrefRaw.replace(/^https?:\/\/[^/]+/i, "");

  const externalId = chunk.match(/data-job-id="([^"]+)"/i)?.[1] || null;
  const title = clean(chunk.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i)?.[1] || "");
  if (!title) return null;

  const company =
    clean(chunk.match(/<p[^>]*title="([^"]+)"[^>]*>/i)?.[1] || "") ||
    clean(chunk.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] || "") ||
    "Unknown Company";

  const location =
    clean(chunk.match(/<span[^>]*>([A-Za-z][A-Za-z .'-]{1,40},\s*Qatar)<\/span>/i)?.[1] || "") ||
    "Qatar";

  const text = clean(chunk.slice(0, 5000));
  const relative = text.match(/((?:\d+|an?)\s+(?:minute|hour|day|week|month)s?\s+ago|just now|yesterday|today)/i)?.[1] || "";

  return {
    title,
    company,
    location,
    apply_url: `${BASE}${href}`,
    description: "",
    source_created_at: parseQatarLivingRelativeDate(relative, now),
    source_platform: "qatarliving",
    external_id: externalId || href.split("/").pop() || null,
    remote_type: parseRemoteType(text),
    employment_type: parseEmploymentType(text),
    seniority_level: parseSeniority(text),
  };
}

function normalizeTitle(value: string): string {
  return decodeHtmlEntities(String(value || ""))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * The search page embeds a schema.org ItemList with the authoritative
 * title -> detail URL mapping. Individual card anchors are occasionally
 * misaligned (promoted/slider markup), so prefer the ItemList URL when the
 * card title matches an entry.
 */
function itemListUrls(html: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    let block: any;
    try {
      block = JSON.parse(m[1].trim());
    } catch {
      continue;
    }
    const lists = Array.isArray(block) ? block : [block];
    for (const list of lists) {
      if (list?.["@type"] !== "ItemList" || !Array.isArray(list.itemListElement)) continue;
      for (const el of list.itemListElement) {
        const name = normalizeTitle(el?.name || "");
        const url = String(el?.url || "");
        if (name && /\/jobs\/jobs\/profile\//.test(url)) map.set(name, url);
      }
    }
  }
  return map;
}

/**
 * Firecrawl's rendered HTML wraps each card in its own anchor
 * (`<a href="..."><div data-ad-type="job">...`), so the card's link sits
 * before the split point. Return that wrapping anchor when it is still open.
 */
function wrappingHref(html: string, cardStart: number): string | undefined {
  const windowStart = Math.max(0, cardStart - 600);
  const window = html.slice(windowStart, cardStart);
  const aStart = window.lastIndexOf('<a ');
  if (aStart === -1) return undefined;
  const anchor = window.slice(aStart);
  if (/<\/a>/i.test(anchor)) return undefined;
  return anchor.match(/href="((?:https?:\/\/[^"]+)?\/en\/jobs\/jobs\/profile\/[^"?#]+)"/i)?.[1];
}

/** Parse the server-rendered search page. Exported for tests. */
export function parseQatarLivingSearchHtml(html: string, now?: Date): QatarLivingJob[] {
  const starts: number[] = [];
  const cardRe = /data-ad-type="job"/gi;
  let cardMatch: RegExpExecArray | null;
  while ((cardMatch = cardRe.exec(html))) starts.push(cardMatch.index);
  const canonicalUrls = itemListUrls(html);
  const jobs: QatarLivingJob[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < starts.length; i++) {
    const start = starts[i];
    const end = i + 1 < starts.length ? starts[i + 1] : html.length;
    // Stop the chunk at the next card/banner so fields cannot leak across cards.
    const card = html.slice(start, end);
    const job = parseCard(card, now, wrappingHref(html, start));
    if (!job) continue;

    const canonical = canonicalUrls.get(normalizeTitle(job.title));
    if (canonical) {
      job.apply_url = canonical;
      job.external_id = canonical.split("/").filter(Boolean).pop() || job.external_id;
    }

    const key = job.external_id || job.apply_url;
    if (seen.has(key)) continue;
    seen.add(key);
    jobs.push(job);
  }

  return jobs;
}

function mapEmploymentTypeName(name: unknown): string {
  const value = String(name || "").toLowerCase();
  if (value.includes("part")) return "part-time";
  if (value.includes("contract")) return "contract";
  if (value.includes("temporar")) return "temporary";
  if (value.includes("intern")) return "internship";
  if (value.includes("freelance")) return "freelance";
  return "full-time";
}

function mapRemoteTypeName(name: unknown): string {
  const value = String(name || "").toLowerCase();
  if (value.includes("remote")) return "remote";
  if (value.includes("hybrid")) return "hybrid";
  if (value.includes("on") && value.includes("site")) return "onsite";
  return "unknown";
}

function positiveNumber(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Map one API job record to the scraper's job shape. */
export function parseQatarLivingApiJob(job: any): QatarLivingJob | null {
  const title = clean(String(job?.title || ""));
  const slug = String(job?.slug || "").trim();
  if (!title || !slug) return null;

  const city = clean(String(job?.city || ""));
  const country = clean(String(job?.country || "Qatar")) || "Qatar";
  const location = [city, country].filter(Boolean).join(", ") || "Qatar";
  const salaryMin = positiveNumber(job?.min_salary);
  const salaryMax = positiveNumber(job?.max_salary);
  const createdAt = job?.created_at ? new Date(job.created_at) : null;

  return {
    title,
    company: clean(String(job?.company_name || "")) || "Unknown Company",
    location,
    apply_url: `${BASE}/en/jobs/jobs/profile/${slug}`,
    description: htmlToText(String(job?.job_description || "")).slice(0, 8000),
    source_created_at: createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt.toISOString() : null,
    source_platform: "qatarliving",
    external_id: String(job?.id || slug),
    remote_type: mapRemoteTypeName(job?.work_arrangement_type_name),
    employment_type: mapEmploymentTypeName(job?.employment_type_name),
    seniority_level: clean(String(job?.career_level_name || "")),
    salary_min: salaryMin,
    salary_max: salaryMax,
    salary_currency: salaryMin || salaryMax ? (country.toLowerCase() === "qatar" ? "QAR" : null) : null,
  };
}

/**
 * Query the jobs search API. Throws when the API is unreachable so the caller
 * can fall back to HTML scraping; returns [] only for a genuine empty result.
 */
async function searchQatarLivingApi(
  keywords: string,
  limit: number,
): Promise<QatarLivingJob[]> {
  const pageSize = Math.min(Math.max(limit, 12), 48);
  const collected: QatarLivingJob[] = [];
  const seen = new Set<string>();
  let page = 1;
  let totalPages = 1;

  while (page <= totalPages && collected.length < limit && page <= 3) {
    const url = `${API_URL}?page=${page}&limit=${pageSize}` +
      `&search=${encodeURIComponent(keywords)}&type=corporate&allJobs=true&sortOrder=default`;
    const resp = await fetch(url, { headers: API_HEADERS });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      throw new Error(`Qatar Living API HTTP ${resp.status}: ${body.slice(0, 160)}`);
    }
    const payload = await resp.json();
    const data = payload?.data || {};
    const jobs: any[] = Array.isArray(data.jobs) ? data.jobs : [];
    totalPages = Number(data.pagination?.totalPages) || 1;
    if (page === 1) {
      console.log(
        `[QatarLivingSearch] API "${keywords}" totalItems=${data.pagination?.totalItems ?? jobs.length} totalPages=${totalPages}`,
      );
    }
    for (const raw of jobs) {
      const job = parseQatarLivingApiJob(raw);
      if (!job) continue;
      const key = job.external_id || job.apply_url;
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push(job);
    }
    page += 1;
  }

  return collected.slice(0, limit);
}

/** HTML fallback: parse the server-rendered `?q=` search page. */
async function searchQatarLivingHtml(
  keywords: string,
  limit: number,
): Promise<QatarLivingJob[]> {
  const pageSize = Math.min(Math.max(limit, 12), 48);
  const url = `${BASE}${SEARCH_PATH}?q=${encodeURIComponent(keywords)}&limit=${pageSize}`;
  console.log(`[QatarLivingSearch] HTML fallback: ${url}`);

  let html = '';
  try {
    const resp = await fetch(url, { headers: HEADERS });
    console.log(`[QatarLivingSearch] HTTP ${resp.status}`);
    html = await resp.text();
    if (isBotChallenge(resp.status, html)) {
      console.warn('[QatarLivingSearch] Cloudflare challenge on direct fetch; using Firecrawl stealth');
      html = await firecrawlHtml(url, { waitFor: 3000 });
    }
  } catch (err: any) {
    console.error(`[QatarLivingSearch] Fetch failed: ${err?.message || err}`);
    html = await firecrawlHtml(url, { waitFor: 3000 });
  }

  if (!html) {
    console.warn('[QatarLivingSearch] Empty response (direct fetch and Firecrawl both failed)');
    return [];
  }

  const parsed = parseQatarLivingSearchHtml(html);
  console.log(`[QatarLivingSearch] Parsed ${parsed.length} cards for "${keywords}"`);
  return parsed.slice(0, limit);
}

/** Search Qatar Living for `keywords` (JSON API first, HTML fallback). */
export async function searchQatarLiving(
  keywords: string,
  limit = 25,
): Promise<QatarLivingJob[]> {
  try {
    const jobs = await searchQatarLivingApi(keywords, limit);
    console.log(`[QatarLivingSearch] API parsed ${jobs.length} jobs for "${keywords}"`);
    return jobs;
  } catch (err: any) {
    console.error(`[QatarLivingSearch] API failed: ${err?.message || err}`);
    return searchQatarLivingHtml(keywords, limit);
  }
}

// ---------------------------------------------------------------------------
// Detail page: schema.org JobPosting JSON-LD
// ---------------------------------------------------------------------------

function htmlToText(value: string): string {
  // Decode first: the JSON-LD description often contains escaped HTML
  // (&lt;p&gt;...), which would otherwise survive tag stripping.
  const decoded = decodeHtmlEntities(String(value || ""));
  const withBreaks = decoded
    .replace(/<\/(p|li|ul|ol|div|h[1-6])>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ");
  return decodeHtmlEntities(stripHtmlTags(withBreaks))
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function jsonLdBlocks(html: string): any[] {
  const blocks: any[] = [];
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    try {
      blocks.push(JSON.parse(m[1].trim()));
    } catch {
      // Some Next.js payloads embed JSON-LD inside escaped flight data; the
      // plain script block above is the one we need.
    }
  }
  return blocks;
}

function findJobPosting(html: string): any | null {
  for (const block of jsonLdBlocks(html)) {
    const candidates = Array.isArray(block) ? block : [block];
    for (const item of candidates) {
      if (item && (item["@type"] === "JobPosting" || (Array.isArray(item["@type"]) && item["@type"].includes("JobPosting")))) {
        return item;
      }
      if (item?.["@graph"]) {
        const found = (item["@graph"] as any[]).find(
          (node) => node?.["@type"] === "JobPosting",
        );
        if (found) return found;
      }
    }
  }
  return null;
}

/** Parse a Qatar Living job detail page into the job shape used by scrape-job-url. */
export function parseQatarLivingJobHtml(html: string, pageUrl: string): Record<string, unknown> | null {
  const posting = findJobPosting(html);
  // Firecrawl's rendered HTML (used when Cloudflare blocks the edge runtime)
  // drops the JSON-LD script, so fall back to the visible page markup.
  if (!posting) return parseQatarLivingVisibleJob(html, pageUrl);

  const address = posting.jobLocation?.address || posting.jobLocation || {};
  const city = address.addressLocality || "";
  const country = address.addressCountry === "QA" ? "Qatar" : address.addressCountry || "";
  const location = [city, country].filter(Boolean).join(", ") || "Qatar";

  const salaryValue = posting.baseSalary?.value || {};
  const currency = posting.baseSalary?.currency || null;
  const salaryMin = Number(salaryValue.minValue ?? salaryValue.value ?? NaN);
  const salaryMax = Number(salaryValue.maxValue ?? NaN);

  const employmentType = Array.isArray(posting.employmentType)
    ? posting.employmentType[0]
    : posting.employmentType;

  return {
    title: clean(posting.title || ""),
    company: clean(posting.hiringOrganization?.name || "") || "Unknown Company",
    location,
    remote_type: parseRemoteType(String(posting.jobLocationType || "")),
    description: htmlToText(posting.description || ""),
    salary_min: Number.isFinite(salaryMin) ? salaryMin : null,
    salary_max: Number.isFinite(salaryMax) ? salaryMax : null,
    salary_currency: currency,
    employment_type: employmentType ? String(employmentType).toLowerCase() : "full-time",
    seniority_level: parseSeniority(String(posting.title || "")),
    requirements: [],
    apply_url: posting.url || pageUrl,
    source_url: pageUrl,
    source_created_at: posting.datePosted ? new Date(posting.datePosted).toISOString() : null,
    external_id: posting.identifier?.value || pageUrl.split("/").pop() || null,
  };
}

/** Plain text of a rendered page, with scripts/styles and tags removed. */
function visiblePageText(html: string): string {
  const withoutScripts = String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  const withBreaks = withoutScripts
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|section|article)>/gi, "\n");
  return decodeHtmlEntities(stripHtmlTags(withBreaks))
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Parse a Qatar Living detail page from its visible markup (no JSON-LD).
 * Firecrawl strips script tags from rendered pages, so this is the path the
 * edge function takes after a Cloudflare challenge.
 */
function parseQatarLivingVisibleJob(html: string, pageUrl: string): Record<string, unknown> | null {
  const title = clean(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "");
  if (!title) return null;

  const companyAnchor = html.match(/<a[^>]*\/company\/([^"/]+)"[^>]*>([\s\S]*?)<\/a>/i);
  let company = clean(companyAnchor?.[2] || "");
  if (!company && companyAnchor?.[1]) {
    // Firecrawl's rendered markup often shows only the company logo, so the
    // anchor text is empty. Derive a readable name from the profile slug.
    company = companyAnchor[1]
      .replace(/-com$/i, "")
      .replace(/[-_]+/g, " ")
      .replace(/\b\w/g, (letter) => letter.toUpperCase())
      .replace(/\bQatarliving\b/i, "Qatar Living")
      .trim();
  }
  company = company || "Confidential";

  const text = visiblePageText(html);
  const locationMatch = text.match(
    /\b(Doha|Lusail|Al Wakrah|Al Rayyan|Al Khor|Umm Salal|Mesaieed|Ras Laffan)(?:\s*,\s*Qatar)?\b/i,
  );
  const location = locationMatch ? `${locationMatch[1]}, Qatar` : "Qatar";

  const jdIndex = text.search(/job description/i);
  let description = jdIndex === -1 ? text : text.slice(jdIndex + "Job Description".length);
  const cutIndex = description.search(/similar jobs|apply now|report this job|related articles/i);
  if (cutIndex !== -1) description = description.slice(0, cutIndex);
  description = description.trim().slice(0, 8000);

  const salaryWindow = `${title}\n${text.slice(0, Math.max(0, jdIndex === -1 ? 1500 : jdIndex + 700))}\n${description.slice(0, 800)}`;
  const salary = normalizeSalary({ description: salaryWindow });
  // The rendered page sometimes only contains the "QAR" label (the amount is
  // client-rendered). Discard implausible token amounts instead of storing
  // a bogus salary such as 0 or 20 QAR.
  const usableSalary = salary && (salary.max ?? salary.min ?? 0) >= 300 ? salary : null;

  const dateText =
    text.match(
      /(?:posted|published)[^0-9a-z]{0,20}((?:\d+|an?)\s+(?:minute|hour|day|week|month)s?\s+ago|yesterday|today|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i,
    )?.[1] ||
    text.match(/((?:\d+|an?)\s+(?:minute|hour|day|week|month)s?\s+ago)/i)?.[1] ||
    null;

  return {
    title,
    company,
    location,
    remote_type: parseRemoteType(text.slice(0, 2000)),
    description,
    salary_min: usableSalary?.min ?? null,
    salary_max: usableSalary?.max ?? null,
    salary_currency: usableSalary?.currency ?? null,
    employment_type: parseEmploymentType(text),
    seniority_level: parseSeniority(title),
    requirements: [],
    apply_url: pageUrl,
    source_url: pageUrl,
    source_created_at: dateText,
    external_id: pageUrl.split("/").filter(Boolean).pop() || null,
  };
}

/**
 * Resolve a Qatar Living job detail URL through the search API.
 *
 * Detail pages sit behind the same Cloudflare challenge as the HTML list
 * pages, but the search API is reachable from the edge runtime. The slug is
 * turned back into keywords and the matching record is returned.
 */
export async function fetchQatarLivingJobFromApi(
  pageUrl: string,
): Promise<Record<string, unknown> | null> {
  let slug = "";
  try {
    const parsed = new URL(pageUrl);
    slug = parsed.pathname.match(/\/jobs\/jobs\/profile\/([^/?#]+)/i)?.[1] || "";
  } catch {
    return null;
  }
  if (!slug) return null;

  const keywords = slug.replace(/-\d+$/i, "").replace(/-/g, " ").trim();
  if (!keywords) return null;

  try {
    const jobs = await searchQatarLivingApi(keywords, 48);
    const wanted = slug.toLowerCase();
    const match = jobs.find((job) => job.apply_url.toLowerCase().endsWith(`/profile/${wanted}`));
    if (!match) return null;
    console.log(`[QatarLiving] Detail resolved via API: ${match.title}`);
    return {
      title: match.title,
      company: match.company,
      location: match.location,
      remote_type: match.remote_type,
      description: match.description,
      salary_min: match.salary_min ?? null,
      salary_max: match.salary_max ?? null,
      salary_currency: match.salary_currency ?? null,
      employment_type: match.employment_type,
      seniority_level: match.seniority_level,
      requirements: [],
      apply_url: match.apply_url,
      source_url: pageUrl,
      source_created_at: match.source_created_at,
      external_id: match.external_id,
    };
  } catch (err: any) {
    console.warn(`[QatarLiving] Detail API lookup failed: ${err?.message || err}`);
    return null;
  }
}

/** Fetch and parse a Qatar Living job detail page (API first, HTML fallback). */
export async function fetchQatarLivingJob(pageUrl: string): Promise<Record<string, unknown> | null> {
  const fromApi = await fetchQatarLivingJobFromApi(pageUrl);
  if (fromApi) return fromApi;

  const resp = await fetch(pageUrl, { headers: HEADERS });
  let html = await resp.text();

  if (isBotChallenge(resp.status, html)) {
    console.warn(`[QatarLiving] Detail page blocked (${resp.status}); using Firecrawl stealth`);
    html = await firecrawlHtml(pageUrl, { waitFor: 2000 });
  }
  if (!html) throw new Error(`Qatar Living detail fetch failed with ${resp.status}`);

  return parseQatarLivingJobHtml(html, pageUrl);
}

export function isQatarLivingJobUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return /(^|\.)qatarliving\.com$/i.test(parsed.hostname) && /\/jobs\/jobs\/profile\//i.test(parsed.pathname);
  } catch {
    return false;
  }
}
