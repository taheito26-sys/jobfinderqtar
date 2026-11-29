// Pure TypeScript module shared by the Deno edge functions and the React app.
// Keep it dependency-free: no Deno, Node or DOM APIs.
//
// Qatar salary normalization.
//
// Boards advertise pay in many shapes: "QAR 8,000 - 10,000", "8k-10k QAR",
// "USD 3,000/month", "Basic 4,000 + housing 1,500 + transport 500",
// "Negotiable", "12,000 per annum". The app stores salary_min / salary_max /
// salary_currency, so this module turns those strings into a comparable figure:
// monthly QAR (the currency of record), with the original values preserved.
//
// Qatar's minimum wage (Ministerial Decision No. 8 of 2021) is QAR 1,800 per
// month for all workers — QAR 1,000 basic + 500 housing + 300 food — so a
// package below that is flagged for the candidate.

export const QAR_MINIMUM_WAGE = 1800;

/** Indicative rates to QAR. Kept in one place so updates are easy. */
const RATES_TO_QAR: Record<string, number> = {
  QAR: 1,
  USD: 3.64,
  EUR: 3.95,
  GBP: 4.62,
  AED: 0.991,
  SAR: 0.97,
  OMR: 9.46,
  KWD: 11.86,
  BHD: 9.65,
  EGP: 0.075,
  INR: 0.043,
  PKR: 0.013,
  JOD: 5.13,
};

const CURRENCY_PATTERNS: Array<{ code: string; pattern: RegExp }> = [
  { code: "QAR", pattern: /\bq\.?\s?a\.?\s?r\.?\b|\bqr\b|\bqrs\b|\briyals?\b|\bريال\b/i },
  { code: "USD", pattern: /\busd\b|\bus\s?\$|\$|\bdollars?\b/i },
  { code: "EUR", pattern: /\beur\b|€|\beuros?\b/i },
  { code: "GBP", pattern: /\bgbp\b|£|\bpounds?\b/i },
  { code: "AED", pattern: /\baed\b|\bdhs?\b|\bdirhams?\b/i },
  { code: "SAR", pattern: /\bsar\b|\bsr\b|\bsaudi riyals?\b/i },
  { code: "OMR", pattern: /\bomr\b|\bomani riyals?\b/i },
  { code: "KWD", pattern: /\bkwd\b|\bkuwaiti dinars?\b/i },
  { code: "BHD", pattern: /\bbhd\b|\bbahraini dinars?\b/i },
  { code: "EGP", pattern: /\begp\b|\begyptian pounds?\b/i },
  { code: "INR", pattern: /\binr\b|₹|\brupees?\b/i },
  { code: "PKR", pattern: /\bpkr\b|\bpakistani rupees?\b/i },
  { code: "JOD", pattern: /\bjod\b|\bjordanian dinars?\b/i },
];

export type SalaryPeriod = "hour" | "day" | "week" | "month" | "year";
export type SalaryPackageType = "package" | "basic" | "unspecified";

export interface SalaryParseInput {
  salary_min?: number | string | null;
  salary_max?: number | string | null;
  salary_currency?: string | null;
  description?: string | null;
  title?: string | null;
  /** Currency assumed when the text has no explicit currency (Qatar → QAR). */
  defaultCurrency?: string;
}

export interface ParsedSalary {
  /** Monthly QAR, rounded. */
  min: number | null;
  max: number | null;
  /** Always "QAR" after normalization. */
  currency: "QAR";
  /** Always "month" after normalization. */
  period: "month";
  package_type: SalaryPackageType;
  /** True when the top of the range is below Qatar's QAR 1,800 minimum. */
  below_minimum: boolean;
  /** True when the range straddles the minimum (min below, max above). */
  straddles_minimum: boolean;
  original: {
    min: number | null;
    max: number | null;
    currency: string | null;
    period: SalaryPeriod | null;
    text: string;
  };
}

/** Number of monthly units in one period (22 working days, 176 hours). */
const PERIOD_DIVISOR: Record<SalaryPeriod, number> = {
  hour: 176,
  day: 22,
  week: 52 / 12,
  month: 1,
  year: 12,
};

function detectCurrency(text: string): string | null {
  for (const { code, pattern } of CURRENCY_PATTERNS) {
    if (pattern.test(text)) return code;
  }
  return null;
}

function detectPeriod(text: string): SalaryPeriod {
  const value = text.toLowerCase();
  if (/(per\s+annum|per\s+year|a\s+year|\/\s*year|yearly|annual|annually|p\.a\.)/.test(value)) return "year";
  if (/(per\s+week|a\s+week|\/\s*week|weekly)/.test(value)) return "week";
  if (/(per\s+day|a\s+day|daily|per\s+diem)/.test(value)) return "day";
  if (/(per\s+hour|an\s+hour|\/\s*hour|hourly)/.test(value)) return "hour";
  return "month";
}

function roundQar(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value);
}

function toMonthlyQar(amount: number, currency: string, period: SalaryPeriod): number {
  const rate = RATES_TO_QAR[currency] ?? 1;
  return roundQar((amount * rate) / PERIOD_DIVISOR[period]);
}

/** Parse "8,500", "8.5k", "12k" into a number. */
function parseAmount(raw: string, hasK: boolean): number {
  const value = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(value)) return 0;
  return hasK ? value * 1000 : value;
}

interface AmountMatch {
  value: number;
  index: number;
  length: number;
}

function findAmounts(text: string): AmountMatch[] {
  const matches: AmountMatch[] = [];
  const re = /(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(k\b)?/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const value = parseAmount(match[1], Boolean(match[2]));
    // Skip year-like numbers and percentages; keep salary-sized values.
    const nearby = text.slice(Math.max(0, match.index - 12), match.index + match[0].length + 12);
    const isYear = value >= 1900 && value <= 2100 && !match[2] && !/qar|usd|aed|sar|omr|kwd|bhd|salary|basic|allowance/i.test(nearby);
    const isPercent = /%/.test(text.slice(match.index + match[0].length, match.index + match[0].length + 2));
    if (value <= 0 || isYear || isPercent) continue;
    matches.push({ value, index: match.index, length: match[0].length });
  }
  return matches;
}

/** Sum separately listed package components (basic + housing + transport…). */
function packageComponents(text: string): number[] {
  const re = /\b(basic(?:\s+salary)?|housing|accommodation|transport|food|allowance|mobile|utilities)\b[^0-9]{0,25}(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k\b)?/gi;
  const seen = new Set<string>();
  const amounts: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const label = match[1].toLowerCase().split(/\s+/)[0];
    if (seen.has(label)) continue;
    seen.add(label);
    const value = parseAmount(match[2], Boolean(match[3]));
    if (value > 0) amounts.push(value);
  }
  return amounts;
}

/** Parse salary text into monthly QAR, or null when nothing usable is found. */
export function parseSalaryText(text: string, defaultCurrency = "QAR"): ParsedSalary | null {
  const source = String(text || "")
    .replace(/\u00a0/g, " ")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  if (!source) return null;

  const cue = /(salary|package|compensation|remuneration|basic|allowance|wage|income|pay\b|qar|usd|aed|sar|omr|kwd|bhd|egp|inr|jod|gbp|eur|\$|€|£|ريال)/i;
  if (!cue.test(source)) return null;

  const currency = detectCurrency(source) || (defaultCurrency || "QAR").toUpperCase();
  if (!RATES_TO_QAR[currency]) return null;
  const period = detectPeriod(source);

  const hasPackageWord = /\b(package|all[- ]inclusive|inclusive of|total compensation)\b/i.test(source);
  const hasBasicWord = /\bbasic\b/i.test(source);
  const components = packageComponents(source);

  let min: number | null = null;
  let max: number | null = null;
  let rawMin: number | null = null;
  let rawMax: number | null = null;
  let packageType: SalaryPackageType = hasPackageWord ? "package" : hasBasicWord ? "basic" : "unspecified";

  if (components.length >= 2) {
    // "Basic 4,000 + housing 1,500 + transport 500" → package total.
    const total = components.reduce((sum, value) => sum + value, 0);
    rawMin = total;
    rawMax = total;
    min = toMonthlyQar(total, currency, period);
    max = min;
    packageType = "package";
  } else {
    const amounts = findAmounts(source);
    if (amounts.length === 0) return null;

    const first = amounts[0];
    const second = amounts[1];
    const between = second
      ? source.slice(first.index + first.length, second.index)
      : "";
    const looksLikeRange = Boolean(second) && /^\s*(?:-|–|—|to|\/|and)\s*$/i.test(between);

    if (looksLikeRange && second) {
      const low = Math.min(first.value, second.value);
      const high = Math.max(first.value, second.value);
      rawMin = low;
      rawMax = high;
      min = toMonthlyQar(low, currency, period);
      max = toMonthlyQar(high, currency, period);
    } else {
      rawMin = first.value;
      min = toMonthlyQar(first.value, currency, period);
      max = null;
    }

    // Heuristic: large bare QAR numbers with no period cue are annual packages
    // ("QAR 96,000" rather than a QAR 96,000 monthly salary).
    if (period === "month" && currency === "QAR" && (min ?? 0) >= 30_000 && !/(month|monthly|\/\s*month)/i.test(source)) {
      min = roundQar((min as number) / 12);
      if (max !== null) max = roundQar(max / 12);
    }
  }

  if (min === null) return null;

  const top = max ?? min;
  const belowMinimum = top > 0 && top < QAR_MINIMUM_WAGE;
  const straddles = min < QAR_MINIMUM_WAGE && top >= QAR_MINIMUM_WAGE;

  return {
    min,
    max,
    currency: "QAR",
    period: "month",
    package_type: packageType,
    below_minimum: belowMinimum,
    straddles_minimum: straddles,
    original: {
      min: rawMin,
      max: rawMax,
      currency,
      period,
      text: source.slice(0, 240),
    },
  };
}

function parseNumeric(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(String(value).replace(/[^\d.]/g, ""));
  return Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * Normalize whatever the source provided (structured fields and/or description
 * text) into monthly QAR. Structured fields win; the description is the
 * fallback for boards that only mention pay in the body.
 */
export function normalizeSalary(input: SalaryParseInput): ParsedSalary | null {
  const fieldMin = parseNumeric(input.salary_min);
  const fieldMax = parseNumeric(input.salary_max);
  const fieldCurrency = String(input.salary_currency || "").trim().toUpperCase();
  const text = `${input.title || ""}\n${String(input.description || "").slice(0, 4000)}`;

  if (fieldMin !== null || fieldMax !== null) {
    const currency = RATES_TO_QAR[fieldCurrency] ? fieldCurrency : detectCurrency(text) || "QAR";
    // Structured fields are monthly in the Qatar market. Only treat large QAR
    // figures as annual when the text never says "monthly" (a bare QAR 96,000
    // package is annual; "annual leave" in a JD must not trigger this).
    let period: SalaryPeriod = "month";
    const largest = Math.max(fieldMin ?? 0, fieldMax ?? 0);
    if (currency === "QAR" && largest >= 30_000 && !/(month|monthly|\/\s*month)/i.test(text)) period = "year";
    const low = fieldMin !== null ? toMonthlyQar(fieldMin, currency, period) : null;
    const high = fieldMax !== null ? toMonthlyQar(fieldMax, currency, period) : null;
    const min = low !== null ? low : high;
    const max = high !== null && high !== min ? high : null;
    const top = max ?? min ?? 0;
    const packageType: SalaryPackageType = /\bpackage\b/i.test(text) ? "package" : /\bbasic\b/i.test(text) ? "basic" : "unspecified";
    return {
      min,
      max,
      currency: "QAR",
      period: "month",
      package_type: packageType,
      below_minimum: top > 0 && top < QAR_MINIMUM_WAGE,
      straddles_minimum: (min ?? 0) < QAR_MINIMUM_WAGE && top >= QAR_MINIMUM_WAGE,
      original: {
        min: fieldMin,
        max: fieldMax,
        currency: fieldCurrency || null,
        period,
        text: text.trim().slice(0, 240),
      },
    };
  }

  return parseSalaryText(text, input.defaultCurrency || "QAR");
}

/** Compact display label, e.g. "QAR 8,000 – 10,000 / month". */
export function formatSalaryRange(salary: Pick<ParsedSalary, "min" | "max"> | null | undefined): string {
  if (!salary?.min && !salary?.max) return "";
  const low = salary.min ?? salary.max ?? 0;
  const high = salary.max ?? salary.min ?? 0;
  const fmt = (value: number) => value.toLocaleString("en-US");
  const range = high && high !== low ? `${fmt(low)} – ${fmt(high)}` : fmt(low);
  return `QAR ${range} / month`;
}
