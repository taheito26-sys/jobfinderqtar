// Pure TypeScript module shared by the Deno edge functions and the React app.
// Keep it dependency-free: no Deno, Node or DOM APIs.
//
// Job posting dates arrive in wildly different shapes: ISO timestamps from
// schema.org JSON-LD, "3 days ago" from Qatar Living cards, "Posted 2 weeks
// ago" from scraped snippets, "29/11/2026" from Gulf boards and even unix
// epochs from APIs. Everything is normalized to a UTC ISO string so sorting,
// freshness badges and stale-listing cleanup behave the same across sources.

export const STALE_AFTER_DAYS = 60;

export interface NormalizedJobDates {
  /** ISO timestamp suitable for `posted_at` / `source_created_at`. */
  posted_at: string | null;
  /** Original normalized value (alias of posted_at, kept for readability). */
  source_created_at: string | null;
  age_days: number | null;
  stale: boolean;
  parsed_from: "absolute" | "relative" | "epoch" | "none";
}

const UNIT_MS: Record<string, number> = {
  second: 1000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 7 * 86_400_000,
  month: 30 * 86_400_000,
  year: 365 * 86_400_000,
};

const MONTHS: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

function atUtc(year: number, monthIndex: number, day: number): Date | null {
  if (!Number.isFinite(year) || !Number.isFinite(monthIndex) || !Number.isFinite(day)) return null;
  const date = new Date(Date.UTC(year, monthIndex, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== monthIndex ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

/**
 * Parse a date-like value. Returns null for empty/unparseable text and for
 * dates in the future beyond a 2-day clock-skew tolerance.
 */
export function parseFlexibleJobDate(value: unknown, now: Date = new Date()): Date | null {
  const date = parseFlexibleJobDateRaw(value, now);
  if (!date || Number.isNaN(date.getTime())) return null;
  if (date.getTime() > now.getTime() + 2 * 86_400_000) return null;
  if (date.getUTCFullYear() < 2000) return null;
  return date;
}

function parseFlexibleJobDateRaw(value: unknown, now: Date): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;

  let text = String(value).trim();
  if (!text) return null;

  // Unix epoch (seconds or milliseconds) as a number or numeric string.
  if (/^\d{10,13}$/.test(text)) {
    const numeric = Number(text);
    const date = new Date(text.length === 13 ? numeric : numeric * 1000);
    return date.getTime() > now.getTime() + 2 * 86_400_000 ? null : date;
  }

  // Drop common prefixes/suffixes without changing the date itself.
  text = text
    .replace(/^(posted|published|listed|updated|date|added)\s*(on|at|:)?\s*/i, "")
    .replace(/\s*\(.*?\)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();

  const lower = text.toLowerCase();

  // Relative dates.
  if (/^(just now|today|few seconds ago|few minutes ago|moments? ago)$/.test(lower)) {
    return new Date(now.getTime());
  }
  if (/^(yesterday|1 day ago)$/.test(lower)) return new Date(now.getTime() - UNIT_MS.day);
  if (/^last week$/.test(lower)) return new Date(now.getTime() - UNIT_MS.week);
  if (/^last month$/.test(lower)) return new Date(now.getTime() - UNIT_MS.month);

  const relative = lower.match(
    /^(\d+\s*\+?|an?|one)\s*(second|minute|hour|day|week|month|year)s?\s*(?:\+|ago|old)?$/
  );
  if (relative) {
    const raw = relative[1].replace(/[+\s]/g, "");
    const amount = /^\d+$/.test(raw) ? Number(raw) : 1;
    const unit = relative[2];
    const date = new Date(now.getTime() - amount * (UNIT_MS[unit] || 0));
    return date;
  }
  // "30+ days ago" / ">30 days"
  const plus = lower.match(/^(\d+)\s*\+\s*(second|minute|hour|day|week|month|year)s?(?:\s+ago)?$/);
  if (plus) {
    return new Date(now.getTime() - Number(plus[1]) * (UNIT_MS[plus[2]] || 0));
  }

  // Compact numeric dates.
  if (/^\d{8}$/.test(text)) {
    const year = Number(text.slice(0, 4));
    const month = Number(text.slice(4, 6)) - 1;
    const day = Number(text.slice(6, 8));
    return atUtc(year, month, day);
  }

  // dd/mm/yyyy (Qatar convention) or mm/dd/yyyy when the day can't be first.
  const numericDate = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (numericDate) {
    let first = Number(numericDate[1]);
    let second = Number(numericDate[2]);
    let year = Number(numericDate[3]);
    if (year < 100) year += 2000;
    if (first > 12 && second <= 12) {
      // dd/mm already
    } else if (second > 12 && first <= 12) {
      [first, second] = [second, first];
    }
    return atUtc(year, second - 1, first);
  }

  // yyyy-mm-dd optionally followed by a time.
  const isoLike = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/);
  if (isoLike) {
    const year = Number(isoLike[1]);
    const month = Number(isoLike[2]) - 1;
    const day = Number(isoLike[3]);
    const hours = Number(isoLike[4] || 0);
    const minutes = Number(isoLike[5] || 0);
    const seconds = Number(isoLike[6] || 0);
    const zone = isoLike[7];
    let date: Date;
    if (zone) {
      date = new Date(text.replace(" ", "T"));
    } else {
      date = new Date(Date.UTC(year, month, day, hours, minutes, seconds));
    }
    return Number.isNaN(date.getTime()) ? null : date;
  }

  // "29 Nov 2026" / "29 November 2026" / "Nov 29, 2026".
  const dayMonthName = text.match(/^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/i);
  if (dayMonthName) {
    const month = MONTHS[dayMonthName[2].toLowerCase()];
    if (month !== undefined) return atUtc(Number(dayMonthName[3]), month, Number(dayMonthName[1]));
  }
  const monthNameDay = text.match(/^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i);
  if (monthNameDay) {
    const month = MONTHS[monthNameDay[1].toLowerCase()];
    if (month !== undefined) return atUtc(Number(monthNameDay[3]), month, Number(monthNameDay[2]));
  }

  // Last resort: let the engine parse ISO-ish strings.
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const date = new Date(text);
    if (!Number.isNaN(date.getTime())) return date;
  }

  return null;
}

/** True when a date is older than the stale threshold (default 60 days). */
export function isStaleJobDate(value: unknown, now: Date = new Date(), staleAfterDays = STALE_AFTER_DAYS): boolean {
  const date = parseFlexibleJobDate(value, now);
  if (!date) return false;
  return now.getTime() - date.getTime() > staleAfterDays * 86_400_000;
}

/**
 * Normalize the date fields on a job-like object. Prefers `source_created_at`,
 * then `posted_at`; returns UTC ISO plus age/staleness metadata.
 */
export function normalizeJobDates(
  input: { source_created_at?: unknown; posted_at?: unknown } | null | undefined,
  now: Date = new Date(),
): NormalizedJobDates {
  const raw = input?.source_created_at ?? input?.posted_at ?? null;
  const date = parseFlexibleJobDate(raw, now);

  if (!date) {
    return { posted_at: null, source_created_at: null, age_days: null, stale: false, parsed_from: "none" };
  }

  const isFuture = date.getTime() > now.getTime() + 2 * 86_400_000;
  if (isFuture) {
    return { posted_at: null, source_created_at: null, age_days: null, stale: false, parsed_from: "none" };
  }

  const ageDays = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 86_400_000));
  const text = String(raw).trim();
  const parsedFrom: NormalizedJobDates["parsed_from"] =
    /^\d{10,13}$/.test(text) ? "epoch" : /ago|yesterday|today|just now|last (week|month)/i.test(text) ? "relative" : "absolute";

  return {
    posted_at: date.toISOString(),
    source_created_at: date.toISOString(),
    age_days: ageDays,
    stale: ageDays > STALE_AFTER_DAYS,
    parsed_from: parsedFrom,
  };
}

/** "Today", "3 days ago", "2 weeks ago" — for feed badges. */
export function formatPostedAge(value: unknown, now: Date = new Date()): string | null {
  const date = parseFlexibleJobDate(value, now);
  if (!date) return null;
  const ageDays = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 86_400_000));
  if (ageDays === 0) return "Today";
  if (ageDays === 1) return "Yesterday";
  if (ageDays < 7) return `${ageDays} days ago`;
  if (ageDays < 30) return `${Math.floor(ageDays / 7)} week${ageDays < 14 ? "" : "s"} ago`;
  if (ageDays < 365) return `${Math.floor(ageDays / 30)} month${ageDays < 60 ? "" : "s"} ago`;
  return `${Math.floor(ageDays / 365)} year${ageDays < 730 ? "" : "s"} ago`;
}
