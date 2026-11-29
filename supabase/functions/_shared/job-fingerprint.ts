// Pure TypeScript module shared by the Deno edge functions and the React app.
// Keep it dependency-free: no Deno, Node or DOM APIs.
//
// Cross-source duplicate fingerprinting for job listings.
//
// The same vacancy is often posted on LinkedIn, GulfTalent, Naukrigulf and
// Qatar Living with slightly different titles ("Accountant (Urgent)",
// "URGENT: Accountant - Doha"), company spellings ("Acme W.L.L." vs "Acme LLC")
// and locations ("Doha, Qatar" vs "Doha Metropolitan Area"). A byte-exact
// comparison misses those; this module reduces each job to a stable key made of
// a cleaned title, cleaned company and the city, then compares keys.

export interface FingerprintInput {
  title?: string | null;
  company?: string | null;
  location?: string | null;
  apply_url?: string | null;
  source_url?: string | null;
}

const TRACKING_PARAMS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "trk",
  "trkinfo",
  "trackingid",
  "ref",
  "referer",
  "referrer",
  "source",
  "src",
  "gh_src",
  "lever-source",
  "lever-origin",
  "fccid",
  "vjs",
  "tk",
  "jk",
  "jobid",
  "job_id",
];

/**
 * Canonical form of an apply URL: lowercase host, drop `www.`, strip tracking
 * query parameters and the fragment, and remove a trailing slash. Returns an
 * empty string for unusable URLs so callers never treat "" as a match.
 */
export function canonicalJobUrl(rawUrl?: string | null): string {
  const value = String(rawUrl || "").trim();
  if (!value) return "";
  try {
    const url = new URL(value);
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    url.protocol = url.protocol.toLowerCase();
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMS.includes(key.toLowerCase())) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    const search = url.searchParams.toString();
    const path = url.pathname.replace(/\/+$/, "") || "/";
    return `${url.protocol}//${url.hostname}${path}${search ? `?${search}` : ""}`;
  } catch {
    return value.split(/[?#]/)[0].replace(/\/+$/, "").toLowerCase();
  }
}

/** Decode the handful of entities that survive HTML-to-text extraction. */
function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

// Words that boards prepend/append to titles without changing the role.
const TITLE_NOISE = new Set([
  "urgent",
  "urgently",
  "hiring",
  "hire",
  "wanted",
  "needed",
  "required",
  "requirement",
  "vacancy",
  "vacancies",
  "opening",
  "openings",
  "opportunity",
  "opportunities",
  "job",
  "jobs",
  "position",
  "positions",
  "role",
  "immediate",
  "immediately",
  "asap",
  "now",
]);

// Company legal-form suffixes and filler words ("Acme W.L.L." -> "acme").
const COMPANY_NOISE = new Set([
  "w",
  "l",
  "wll",
  "llc",
  "llp",
  "ltd",
  "limited",
  "inc",
  "incorporated",
  "co",
  "company",
  "corp",
  "corporation",
  "est",
  "establishment",
  "trading",
  "contracting",
  "qatar",
  "qa",
  "the",
  "and",
]);

const CITY_ALIASES: Record<string, string> = {
  "doha metropolitan area": "doha",
  "doha metro": "doha",
  "al rayyan": "rayyan",
  "ar rayyan": "rayyan",
  "al wakrah": "wakrah",
  "al wakra": "wakrah",
  "al khor": "khor",
  "al daayen": "daayen",
  "umm salal": "umm salal",
  "um salal": "umm salal",
  "messaieed": "mesaieed",
  "mesaieed": "mesaieed",
  "ras laffan": "ras laffan",
  "ras laffan industrial city": "ras laffan",
};

/** Lowercase, strip punctuation and collapse whitespace. */
function baseText(value?: string | null): string {
  return decodeEntities(String(value || ""))
    .toLowerCase()
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Role-focused title: drops parentheticals ("(Remote)"), seniority-neutral
 * noise words ("Urgent", "Hiring", "Job") and gender markers ("M/F"), then
 * collapses whitespace.
 */
export function normalizeTitleForFingerprint(title?: string | null): string {
  // Remove parentheticals before punctuation is flattened to spaces, otherwise
  // the brackets themselves are gone and "(Doha)" survives as a title token.
  let value = baseText(
    String(title || "")
      .replace(/\([^)]*\)/g, " ")
      .replace(/\[[^\]]*\]/g, " ")
      .replace(/\bm\s*\/\s*f\b|\bmale\s*\/\s*female\b|\bfemale\s*\/\s*male\b/gi, " ")
  );
  const tokens = value.split(" ").filter((token) => token && !TITLE_NOISE.has(token));
  // Keep a title usable even if every token was noise ("Urgent Hiring").
  const result = tokens.length ? tokens.join(" ") : value;
  return result.replace(/\s+/g, " ").trim();
}

/** Company name without legal suffixes or country filler. */
export function normalizeCompanyForFingerprint(company?: string | null): string {
  const tokens = baseText(company)
    .split(" ")
    .filter((token) => token && !COMPANY_NOISE.has(token));
  return tokens.join(" ").trim();
}

/**
 * City key: first comma segment, with common Doha-area aliases folded together.
 * A location of just "Qatar" yields "" so the fingerprint falls back to
 * title + company instead of pretending every Qatar job is in one city.
 */
export function normalizeCityForFingerprint(location?: string | null): string {
  const first = String(location || "").split(",")[0];
  let city = baseText(first);
  if (!city) return "";
  if (city === "qatar" || city === "state of qatar") return "";
  if (city === "doha qatar") return "doha";
  city = CITY_ALIASES[city] || city;
  if (city.includes("doha")) return "doha";
  if (city.includes("wakrah") || city.includes("wakra")) return "wakrah";
  if (city.includes("rayyan")) return "rayyan";
  if (city.includes("laffan")) return "ras laffan";
  return city;
}

/** Human-readable fingerprint: `title|company|city`. Empty when unusable. */
export function jobFingerprintKey(input: FingerprintInput): string {
  const title = normalizeTitleForFingerprint(input.title);
  const company = normalizeCompanyForFingerprint(input.company);
  if (!title || !company) return "";
  const city = normalizeCityForFingerprint(input.location);
  return `${title}|${company}|${city}`;
}

/** FNV-1a 32-bit hash, hex encoded — compact fingerprint for storage. */
export function hashFingerprint(key: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export interface JobFingerprint {
  /** Readable `title|company|city` key; empty when title/company missing. */
  key: string;
  /** Short hash of the key; empty when key is empty. */
  hash: string;
}

export function jobFingerprint(input: FingerprintInput): JobFingerprint {
  const key = jobFingerprintKey(input);
  return { key, hash: key ? hashFingerprint(key) : "" };
}

/** Locations are compatible when equal or when either is missing. */
function citiesCompatible(a: string, b: string): boolean {
  if (!a || !b) return true;
  return a === b || a.includes(b) || b.includes(a);
}

/**
 * True when two listings represent the same vacancy: identical canonical URL,
 * identical fingerprint, or (when a fingerprint is unavailable) the same
 * cleaned title + company in a compatible city.
 */
export function areLikelyDuplicates(a: FingerprintInput, b: FingerprintInput): boolean {
  const urlA = canonicalJobUrl(a.apply_url || a.source_url);
  const urlB = canonicalJobUrl(b.apply_url || b.source_url);
  if (urlA && urlA === urlB) return true;

  const keyA = jobFingerprintKey(a);
  const keyB = jobFingerprintKey(b);
  if (keyA && keyB && keyA === keyB) return true;

  const titleA = normalizeTitleForFingerprint(a.title);
  const titleB = normalizeTitleForFingerprint(b.title);
  const companyA = normalizeCompanyForFingerprint(a.company);
  const companyB = normalizeCompanyForFingerprint(b.company);
  if (!titleA || !titleB || !companyA || !companyB) return false;
  return (
    titleA === titleB &&
    companyA === companyB &&
    citiesCompatible(normalizeCityForFingerprint(a.location), normalizeCityForFingerprint(b.location))
  );
}

/**
 * Remove duplicates from a list, keeping the first occurrence (callers usually
 * sort by relevance first). Jobs without a usable fingerprint are only
 * deduplicated by URL.
 */
export function dedupeByFingerprint<T extends FingerprintInput>(jobs: T[]): T[] {
  const seenUrls = new Set<string>();
  const seenKeys = new Set<string>();
  const out: T[] = [];
  for (const job of jobs) {
    const url = canonicalJobUrl(job.apply_url || job.source_url);
    const key = jobFingerprintKey(job);
    if (url && seenUrls.has(url)) continue;
    if (key && seenKeys.has(key)) continue;
    if (url) seenUrls.add(url);
    if (key) seenKeys.add(key);
    out.push(job);
  }
  return out;
}
