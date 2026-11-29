/**
 * Tanqeeb — MENA job aggregator with a Qatar section.
 *
 * Endpoint:
 *   https://www.tanqeeb.com/en/jobs/qatar?search=<keywords>
 *
 * IMPORTANT (verified 2026-11-30): tanqeeb.com sits behind an AWS ELB WAF that
 * answers HTTP 403 to every request from this datacenter, including the
 * r.jina.ai browser engine and its own sitemap — it is almost certainly
 * geo/IP-filtered. The adapter therefore fails fast instead of burning the
 * 12s source timeout, and starts returning jobs automatically once the site
 * is reachable (proxy, API key, or a runner inside the GCC).
 *
 * Parsing is defensive because the markup cannot be verified live:
 *   1. Prefer schema.org JobPosting JSON-LD blocks (most boards embed them).
 *   2. Fall back to anchors whose href looks like a Tanqeeb job page.
 */

import { decodeHtmlEntities, stripHtmlTags } from "./rss-parser.ts";

export interface TanqeebJob {
  title: string;
  company: string;
  location: string;
  apply_url: string;
  description: string;
  source_created_at: string | null;
  source_platform: "tanqeeb";
  external_id: string | null;
  remote_type: string;
  employment_type: string;
  seniority_level: string;
}

const BASE = "https://www.tanqeeb.com";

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

let warnedBlocked = false;

function clean(value: string): string {
  return decodeHtmlEntities(stripHtmlTags(value || ""))
    .replace(/\s+/g, " ")
    .trim();
}

function parseRemoteType(text: string): string {
  if (/\bremote\b/i.test(text)) return "remote";
  if (/\bhybrid\b/i.test(text)) return "hybrid";
  if (/\bon[- ]?site\b/i.test(text)) return "onsite";
  return "unknown";
}

function jsonLdPostings(html: string): any[] {
  const postings: any[] = [];
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    try {
      const block = JSON.parse(m[1].trim());
      const items = Array.isArray(block) ? block : block?.["@graph"] ? block["@graph"] : [block];
      for (const item of items) {
        if (item?.["@type"] === "JobPosting") postings.push(item);
        if (item?.["@type"] === "ItemList" && Array.isArray(item.itemListElement)) {
          for (const el of item.itemListElement) {
            const node = el.item || el;
            if (node?.["@type"] === "JobPosting") postings.push(node);
          }
        }
      }
    } catch {
      // ignore malformed blocks
    }
  }
  return postings;
}

function jobFromPosting(posting: any, now = new Date()): TanqeebJob | null {
  const title = clean(posting.title || "");
  const url = String(posting.url || posting["@id"] || "");
  if (!title || !/^https?:\/\//.test(url)) return null;

  const address = posting.jobLocation?.address || posting.jobLocation || {};
  const city = address.addressLocality || "";
  const country = address.addressCountry === "QA" ? "Qatar" : address.addressCountry || "";
  const employmentType = Array.isArray(posting.employmentType)
    ? posting.employmentType[0]
    : posting.employmentType;
  const datePosted = posting.datePosted ? new Date(posting.datePosted) : null;

  return {
    title,
    company: clean(posting.hiringOrganization?.name || "") || "Unknown Company",
    location: [city, country].filter(Boolean).join(", ") || "Qatar",
    apply_url: url,
    description: "",
    source_created_at: datePosted && !Number.isNaN(datePosted.getTime()) ? datePosted.toISOString() : null,
    source_platform: "tanqeeb",
    external_id: posting.identifier?.value || url.split("/").filter(Boolean).pop() || null,
    remote_type: parseRemoteType(String(posting.jobLocationType || "")),
    employment_type: employmentType ? String(employmentType).toLowerCase() : "full-time",
    seniority_level: "",
  };
}

/** Parse a Tanqeeb results page. Exported for tests. */
export function parseTanqeebHtml(html: string, now = new Date()): TanqeebJob[] {
  const jobs: TanqeebJob[] = [];
  const seen = new Set<string>();

  for (const posting of jsonLdPostings(html)) {
    const job = jobFromPosting(posting, now);
    if (!job || seen.has(job.apply_url)) continue;
    seen.add(job.apply_url);
    jobs.push(job);
  }
  if (jobs.length > 0) return jobs;

  // Fallback: anchors that point at a job detail page.
  const anchorRe = /<a[^>]+href="([^"]*(?:\/en\/job\/|\/job\/|\/jobs\/[^"?#]+-\d+)[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(html))) {
    const href = m[1];
    const title = clean(m[2]);
    if (!title || title.length < 3 || title.length > 160) continue;
    const url = href.startsWith("http") ? href : `${BASE}${href.startsWith("/") ? "" : "/"}${href}`;
    if (seen.has(url)) continue;
    seen.add(url);
    jobs.push({
      title,
      company: "Unknown Company",
      location: "Qatar",
      apply_url: url,
      description: "",
      source_created_at: null,
      source_platform: "tanqeeb",
      external_id: url.split("/").filter(Boolean).pop() || null,
      remote_type: "unknown",
      employment_type: "full-time",
      seniority_level: "",
    });
  }

  return jobs;
}

/** Search Tanqeeb; returns [] immediately when the WAF blocks the request. */
export async function searchTanqeeb(
  keywords: string,
  limit = 25,
): Promise<TanqeebJob[]> {
  const url = `${BASE}/en/jobs/qatar?search=${encodeURIComponent(keywords)}`;
  console.log(`[TanqeebSearch] Fetching: ${url}`);

  let resp: Response;
  try {
    resp = await fetch(url, { headers: HEADERS });
  } catch (err: any) {
    console.warn(`[TanqeebSearch] Fetch failed: ${err?.message || err}`);
    return [];
  }

  if (resp.status === 403) {
    if (!warnedBlocked) {
      console.warn(
        "[TanqeebSearch] HTTP 403 from the AWS WAF — tanqeeb.com blocks this datacenter's IPs (geo-filtered). " +
          "Source stays wired but returns nothing until a proxy/API key or a GCC-based runner is configured.",
      );
      warnedBlocked = true;
    }
    return [];
  }
  if (!resp.ok) {
    console.warn(`[TanqeebSearch] HTTP ${resp.status}`);
    return [];
  }

  const html = await resp.text();
  const parsed = parseTanqeebHtml(html);
  console.log(`[TanqeebSearch] Parsed ${parsed.length} jobs for "${keywords}"`);
  return parsed.slice(0, limit);
}
