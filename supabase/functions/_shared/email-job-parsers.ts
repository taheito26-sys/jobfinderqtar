/**
 * Parsers for job-alert digest emails (NaukriGulf, LinkedIn, Bayt, GulfTalent).
 *
 * Why parse the TEXT part rather than the HTML?
 * These senders rewrite their email markup constantly, and the previous
 * generation of scrapers in this repo broke precisely because they were pinned
 * to HTML class names. The plain-text rendering ("Title / Company / N - M Years
 * / Location") has been stable for years and is what Gmail hands us in the
 * text/plain MIME part. HTML is used only to recover apply links, which are
 * optional — a job without a link is still worth importing.
 *
 * SECURITY — auto-login tokens:
 * NaukriGulf digests state outright that the mail "allows auto login to the
 * account", and their links carry tokens that authenticate as the recipient.
 * LinkedIn and Bayt alerts embed similar tracking/identity parameters. Every
 * URL extracted here goes through stripAuthTokens() before it is stored, so
 * account-bearing credentials never reach the jobs table.
 */

export interface ParsedEmailJob {
  title: string;
  company: string;
  location: string;
  /** Country parsed off the location, used to flag non-Qatar roles. */
  country: string;
  is_qatar: boolean;
  experience: string;
  apply_url: string;
  posted_hint: string;
  source_platform: string;
  /** Short teaser from the alert email, used as the description when present. */
  snippet?: string;
}

export interface ParsedDigest {
  jobs: ParsedEmailJob[];
  parser: string;
}

/** Query parameters that carry identity, session or tracking data. */
const SENSITIVE_PARAMS = [
  // NaukriGulf auto-login / identity
  "aut", "autologin", "auto_login", "token", "authtoken", "auth", "sid", "uid",
  "userid", "user_id", "email", "emailid", "e", "xz", "xp",
  // LinkedIn
  "trk", "trkinfo", "midtoken", "midsig", "eid", "lipi", "licu", "trkemail",
  "otptoken", "logintoken",
  // Generic tracking
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
  "gclid", "fbclid", "mc_eid", "mc_cid", "ref", "referer", "referrer", "src",
];

/**
 * Remove identity/tracking parameters from a URL.
 * Anything we cannot parse is discarded rather than stored, because an
 * unparseable string may still contain a raw token.
 */
export function stripAuthTokens(rawUrl: string): string {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return "";
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return "";

  for (const key of [...url.searchParams.keys()]) {
    if (SENSITIVE_PARAMS.includes(key.toLowerCase())) {
      url.searchParams.delete(key);
    }
  }

  // Credentials embedded in the authority (https://user:pass@host) are dropped.
  url.username = "";
  url.password = "";
  url.hash = "";

  return url.toString();
}

const QATAR_PATTERN = /\b(qatar|doha|lusail|al\s*wakrah|al\s*rayyan)\b/i;

/**
 * Unwrap click-tracking wrappers.
 *
 * NaukriGulf sends every link in its digests through
 * `ccs-tracking.naukrigulf.com?data=…&redirect=<real URL>`; the redirect target
 * is the actual job page. Storing the wrapper instead meant every job in every
 * digest shared one near-identical tracking URL, so the scan treated 719 of
 * 720 parsed jobs as duplicates of the first one. Resolving the redirect (up to
 * three hops) and stripping identity parameters gives one stable URL per job.
 */
export function resolveTrackedLink(rawUrl: string): string {
  let current = stripAuthTokens(rawUrl);
  for (let depth = 0; depth < 4 && current; depth++) {
    let url: URL;
    try {
      url = new URL(current);
    } catch {
      return "";
    }
    // "redirect" is the outer tracking hop; "rUrl" is the nested target inside
    // NaukriGulf's mailer-login bounce page.
    let redirect = "";
    for (const name of ["redirect", "rUrl", "rurl", "url", "u", "target"]) {
      const value = url.searchParams.get(name);
      if (value) {
        redirect = value;
        break;
      }
    }
    if (!redirect) return current;
    const next = stripAuthTokens(redirect);
    if (!next) return current;
    current = next;
  }
  // Digest mailers append their own campaign parameters to the resolved job
  // page; they are pure noise once the real URL is known.
  try {
    const finalUrl = new URL(current);
    if (/naukrigulf\.com$/i.test(finalUrl.hostname)) {
      for (const name of ["mailerId", "filename", "jobPosition", "lang"]) {
        finalUrl.searchParams.delete(name);
      }
    }
    return finalUrl.toString();
  } catch {
    return current;
  }
}

/**
 * Pull the country out of a digest location string.
 * Format is "City , City - Country" or just "Country - Country".
 */
export function parseLocation(raw: string): { location: string; country: string; is_qatar: boolean } {
  const location = String(raw || "").replace(/\s+/g, " ").trim();
  if (!location) return { location: "", country: "", is_qatar: false };

  // Everything after the last " - " is the country.
  const dashIndex = location.lastIndexOf(" - ");
  const country = dashIndex === -1 ? location : location.slice(dashIndex + 3).trim();

  return {
    location,
    country,
    is_qatar: QATAR_PATTERN.test(location),
  };
}

function cleanLine(line: string): string {
  return line.replace(/\s+/g, " ").trim();
}

/** Lines that are digest chrome rather than job data. */
const NOISE_PATTERNS: RegExp[] = [
  /^easy apply$/i,
  /^get app$/i,
  /^view all jobs$/i,
  /^do you find these jobs relevant/i,
  /^here are job opportunities/i,
  /^hi\b/i,
  /^unsubscribe/i,
  /^inbox$/i,
  /^to me$/i,
  /^get notified/i,
  /^this mail is intended/i,
  /^your daily job matches/i,
  /^\d+\s*-\s*\d+\s*years?$/i,
  /^\d+[dhm]$/i,                       // relative age: "2d", "4d"
  /^\d{1,2}\s+[A-Za-z]{3}$/,           // absolute date: "8 Jul"
  /^[\s|]*$/,
];

function isNoise(line: string): boolean {
  return NOISE_PATTERNS.some((pattern) => pattern.test(line));
}

/** "8 Jul" / "2d" / "4d" — kept as a hint, not resolved to a timestamp. */
const DATE_LINE = /^(\d{1,2}\s+[A-Za-z]{3}|\d+[dhm])$/;
const EXPERIENCE_LINE = /^(\d+)\s*-\s*(\d+)\s*years?$/i;

/**
 * Parse a NaukriGulf "daily job matches" digest.
 *
 * Each job block is anchored on its experience line ("10 - 16 Years"), which is
 * the one element every entry has and no chrome line imitates. The title and
 * company are the two preceding non-noise lines; the location is the next
 * non-noise line after it. Anchoring this way means greeting and footer text is
 * skipped without needing to know where the job list starts or ends.
 */
export function parseNaukrigulfDigest(text: string, html = ""): ParsedEmailJob[] {
  const lines = String(text || "").split(/\r?\n/).map(cleanLine);
  const links = extractJobLinks(html, /naukrigulf\.com/i);
  const jobs: ParsedEmailJob[] = [];

  for (let i = 0; i < lines.length; i++) {
    const expMatch = lines[i].match(EXPERIENCE_LINE);
    if (!expMatch) continue;

    // Walk backwards for company then title, skipping blanks/chrome.
    const preceding: string[] = [];
    for (let j = i - 1; j >= 0 && preceding.length < 2; j--) {
      const candidate = lines[j];
      if (!candidate || isNoise(candidate)) continue;
      preceding.push(candidate);
    }
    if (preceding.length < 2) continue;

    const [company, title] = preceding;

    // Walk forwards for the location line.
    let location = "";
    for (let j = i + 1; j < lines.length; j++) {
      const candidate = lines[j];
      if (!candidate) continue;
      if (DATE_LINE.test(candidate)) break;      // ran past the block
      if (isNoise(candidate)) continue;
      location = candidate;
      break;
    }

    const parsedLocation = parseLocation(location);

    jobs.push({
      title,
      company,
      ...parsedLocation,
      experience: `${expMatch[1]} - ${expMatch[2]} Years`,
      apply_url: links[jobs.length] ?? "",
      posted_hint: findDateHint(lines, i),
      source_platform: "naukrigulf",
    });
  }

  // Filtering happens after link assignment so the nth block still owns the
  // nth link; dropping entries inside the loop would shift every later URL.
  return jobs.filter((job) => !isNaukrigulfNoise(job));
}

/**
 * Digest footers and newsletter teasers occasionally imitate the job layout
 * (a title line, a "company" line, an experience line). They are not postings.
 */
function isNaukrigulfNoise(job: ParsedEmailJob): boolean {
  const title = job.title.trim();
  const company = job.company.trim();
  if (!title || !company) return true;
  // Footer helpdesk lines: "abuse@naukrigulf.com", "support@..."
  if (company.includes("@")) return true;
  if (/^(how do you|if you|report to|this mail|follow us|download the|view all)/i.test(title)) {
    return true;
  }
  // Editorial articles live under /career-tips/ and /news/, not job pages.
  if (job.apply_url && /naukrigulf\.com\/(career-tips|news|blog)\//i.test(job.apply_url)) {
    return true;
  }
  return false;
}

/** The date line that closes a job block, if present. */
function findDateHint(lines: string[], experienceIndex: number): string {
  for (let j = experienceIndex + 1; j < Math.min(lines.length, experienceIndex + 6); j++) {
    if (DATE_LINE.test(lines[j])) return lines[j];
  }
  return "";
}

/**
 * Collect job links from the HTML part, in document order, de-duplicated.
 * Returns [] when no HTML is available — links are a bonus, not a requirement.
 */
export function extractJobLinks(html: string, hostPattern: RegExp): string[] {
  if (!html) return [];
  const seen = new Set<string>();
  const links: string[] = [];
  for (const match of String(html).matchAll(/<a\b[^>]*href=["']([^"']+)["']/gi)) {
    // HTML-escaped query separators ("&amp;redirect=") must be decoded first,
    // otherwise the redirect parameter is invisible to URLSearchParams.
    const href = match[1].replace(/&amp;/gi, "&").replace(/&#0*38;/g, "&");
    const cleaned = resolveTrackedLink(href);
    if (!cleaned || !hostPattern.test(cleaned)) continue;
    // Skip obvious chrome destinations.
    if (/unsubscribe|preferences|privacy|terms|\/app\b|play\.google|apps\.apple|mailerlogin|\/login\b|\/settings\b/i.test(cleaned)) {
      continue;
    }
    // Homepage and section landing pages are not job postings.
    let path = "";
    try {
      path = new URL(cleaned).pathname.replace(/\/+$/, "");
    } catch {
      continue;
    }
    if (!path) continue;
    const key = cleaned.split("?")[0].replace(/\/+$/, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    links.push(cleaned);
  }
  return links;
}

/**
 * Parse a LinkedIn job-alert email.
 * LinkedIn's text part renders each job as "Title" / "Company · Location".
 */
export function parseLinkedInAlert(text: string, html = ""): ParsedEmailJob[] {
  const lines = String(text || "").split(/\r?\n/).map(cleanLine);
  const links = extractJobLinks(html, /linkedin\.com/i);
  const jobs: ParsedEmailJob[] = [];

  for (let i = 0; i < lines.length; i++) {
    // "Company · Doha, Qatar" — the middot separator is LinkedIn's marker.
    const parts = lines[i].split("·").map((part) => part.trim());
    if (parts.length < 2) continue;

    const company = parts[0];
    const location = parts.slice(1).join(", ");
    if (!company || !location) continue;

    // Title is the closest preceding non-noise line.
    let title = "";
    for (let j = i - 1; j >= 0; j--) {
      if (!lines[j] || isNoise(lines[j])) continue;
      title = lines[j];
      break;
    }
    if (!title || isNoise(title)) continue;

    jobs.push({
      title,
      company,
      ...parseLocation(location),
      experience: "",
      apply_url: links[jobs.length] ?? "",
      posted_hint: "",
      source_platform: "linkedin",
    });
  }

  return jobs;
}

/**
 * Parse a Bayt or GulfTalent alert email.
 * Both render "Title" / "Company" / "Location" on consecutive lines, so we key
 * off a location line that names a known Gulf country.
 */
const GULF_COUNTRY = /\b(qatar|united arab emirates|uae|saudi arabia|kuwait|bahrain|oman|egypt|jordan|lebanon)\b/i;

/** Cities that appear on Indeed's "Company - City" line without a country. */
const GULF_CITY = /\b(doha|lusail|al wakrah|al khor|al rayyan|dubai|abu dhabi|sharjah|riyadh|jeddah|dammam|kuwait city|manama|cairo|amman|beirut|muscat)\b/i;

/**
 * Indeed digests ("4 new infrastructure architect jobs") render each role as
 * three consecutive lines:
 *   Senior Solution Architect
 *   Cognizant - Doha
 *   [salary] [Easily apply] description… date
 *   https://qa.indeed.com/rc/clk/dl?jk=<id>…
 * The text part always carries the links, so the HTML is only a fallback.
 */
export function parseIndeedAlert(text: string, html = ""): ParsedEmailJob[] {
  const lines = String(text || "").split(/\r?\n/).map(cleanLine);
  const jobs: ParsedEmailJob[] = [];
  const seen = new Set<string>();
  const isUrl = (line: string) => /^https?:\/\/\S+/i.test(line);
  for (let i = 1; i < lines.length; i++) {
    const match = lines[i].match(/^(.{2,80}?)\s+-\s+(.{2,80})$/);
    if (!match) continue;
    const company = match[1].trim();
    const location = match[2].trim();
    if (!GULF_COUNTRY.test(location) && !GULF_CITY.test(location)) continue;
    // The title is the closest preceding line that is neither chrome nor a link.
    let title = "";
    for (let j = i - 1; j >= 0; j--) {
      const candidate = lines[j];
      if (!candidate || isNoise(candidate) || isUrl(candidate)) continue;
      if (/^(jobs? \d|see matching|indeed job alert|new .* jobs)/i.test(candidate)) continue;
      title = candidate;
      break;
    }
    if (!title || isUrl(title) || title.length < 2) continue;
    const key = `${title.toLowerCase()}|${company.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // The role's own tracking link is the first URL after the company line.
    const rawLink = lines.slice(i + 1).find(isUrl) || "";
    jobs.push({
      title,
      company,
      ...parseLocation(location),
      experience: "",
      apply_url: canonicalIndeedUrl(rawLink),
      posted_hint: "",
      source_platform: "indeed",
      snippet: indeedSnippet(lines, i),
    });
  }
  return jobs;
}

/**
 * The teaser paragraph between "Company - City" and the job link: skip salary,
 * "Easily apply", date lines and the next job's title, keep the longest prose.
 */
function indeedSnippet(lines: string[], companyIndex: number): string {
  let snippet = "";
  for (let j = companyIndex + 1; j < Math.min(lines.length, companyIndex + 8); j++) {
    const line = lines[j];
    if (!line) continue;
    if (/^https?:\/\//i.test(line)) break;
    if (/^(easily apply|just posted|today|yesterday|\d+\s+(day|hour|minute)s? ago)$/i.test(line)) continue;
    if (/^(qar|aed|sar|usd|egp)\b/i.test(line) || /\ba month$|\ba year$/i.test(line)) continue;
    if (line.length > snippet.length && line.length >= 25) snippet = line;
  }
  return snippet;
}

/** Indeed click-tracking URL -> stable viewjob URL (the tracking id is jk). */
export function canonicalIndeedUrl(rawUrl: string): string {
  const cleaned = stripAuthTokens(rawUrl);
  if (!cleaned) return "";
  try {
    const url = new URL(cleaned);
    if (!/indeed\./i.test(url.hostname)) return cleaned;
    const jk = url.searchParams.get("jk");
    if (jk && /^[0-9a-z]{8,}$/i.test(jk)) {
      return `https://${url.hostname.replace(/^[a-z]{2}\./i, "")}/viewjob?jk=${jk}`;
    }
    // Sponsored "pagead/clk" hops carry no job key; without one the link is
    // useless to the user, so it is stored as empty rather than as a dead URL.
    return "";
  } catch {
    return "";
  }
}

export function parseGulfBoardAlert(
  text: string,
  html = "",
  platform: "bayt" | "gulftalent" = "bayt",
): ParsedEmailJob[] {
  const lines = String(text || "").split(/\r?\n/).map(cleanLine);
  const hostPattern = platform === "bayt" ? /bayt\.com/i : /gulftalent\.com/i;
  const links = extractJobLinks(html, hostPattern);
  const jobs: ParsedEmailJob[] = [];

  for (let i = 2; i < lines.length; i++) {
    const location = lines[i];
    if (!GULF_COUNTRY.test(location) || isNoise(location)) continue;

    const company = lines[i - 1];
    const title = lines[i - 2];
    if (!company || !title || isNoise(company) || isNoise(title)) continue;

    jobs.push({
      title,
      company,
      ...parseLocation(location),
      experience: "",
      apply_url: links[jobs.length] ?? "",
      posted_hint: "",
      source_platform: platform,
    });
  }

  return jobs;
}

/**
 * Best-effort parser for job emails we do not have a dedicated format for.
 * Looks for "Title at Company" / "Title - Company" constructions near a line
 * naming a Gulf location. Deliberately conservative: a wrong import is worse
 * than a missed one, so anything ambiguous is skipped.
 */
export function parseGenericJobEmail(text: string, html = ""): ParsedEmailJob[] {
  const lines = String(text || "").split(/\r?\n/).map(cleanLine);
  const links = extractJobLinks(html, /https?:/i).filter(
    (link) => !/fonts\.googleapis|googleapis\.com\/css|\.(css|js|png|jpe?g|svg|gif)(\?|$)/i.test(link),
  );
  const jobs: ParsedEmailJob[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || isNoise(line) || line.length > 160) continue;
    const match = line.match(/^(.{3,90}?)\s+(?:at|@|[-–—|])\s+(.{2,60})$/i);
    if (!match) continue;
    const title = match[1].trim();
    const company = match[2].trim();
    // A "title" that names a country is almost certainly a location line.
    if (GULF_COUNTRY.test(title)) continue;
    if (!/[a-z]/i.test(title) || !/[a-z]/i.test(company)) continue;
    // Marketing copy ("Should you take a better job - a smaller company?")
    // wraps across lines and imitates the "Title - Company" shape.
    if (title.endsWith('?') || company.endsWith('?')) continue;
    if (/^(make smarter|how do|how to|should you|your future|discover|unlock|explore)\b/i.test(title)) {
      continue;
    }
    // Require a Gulf location nearby; without one the line is probably prose.
    const locationLine =
      lines.slice(Math.max(0, i - 2), i + 4).find((candidate) => GULF_COUNTRY.test(candidate)) || "";
    if (!locationLine) continue;
    const key = `${title.toLowerCase()}|${company.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    jobs.push({
      title,
      company,
      ...parseLocation(locationLine),
      experience: "",
      apply_url: links[jobs.length] ?? "",
      posted_hint: "",
      source_platform: "email",
    });
  }

  return jobs;
}

/** Sender/subject signatures used to pick a parser. */
export function detectDigestType(from: string, subject = ""): string {
  const haystack = `${from} ${subject}`.toLowerCase();
  if (/naukrigulf/.test(haystack)) return "naukrigulf";
  if (/linkedin/.test(haystack)) return "linkedin";
  if (/bayt/.test(haystack)) return "bayt";
  if (/gulftalent/.test(haystack)) return "gulftalent";
  if (/indeed/.test(haystack)) return "indeed";
  return "generic";
}

/**
 * Parse a job-alert email, choosing the parser from its sender.
 * Falls back to the generic parser when a dedicated one yields nothing, so an
 * unexpected redesign degrades instead of silently importing zero jobs.
 */
export function parseJobEmail(input: {
  from: string;
  subject?: string;
  text: string;
  html?: string;
}): ParsedDigest {
  const { from, subject = "", text, html = "" } = input;
  const type = detectDigestType(from, subject);

  let jobs: ParsedEmailJob[] = [];
  switch (type) {
    case "naukrigulf":
      jobs = parseNaukrigulfDigest(text, html);
      break;
    case "linkedin":
      jobs = parseLinkedInAlert(text, html);
      break;
    case "bayt":
    case "gulftalent":
      jobs = parseGulfBoardAlert(text, html, type);
      break;
    case "indeed":
      jobs = parseIndeedAlert(text, html);
      break;
    default:
      jobs = parseGenericJobEmail(text, html);
  }

  if (jobs.length === 0 && type !== "generic") {
    const fallback = parseGenericJobEmail(text, html);
    if (fallback.length > 0) return { jobs: fallback, parser: `${type}->generic` };
  }

  return { jobs, parser: type };
}
