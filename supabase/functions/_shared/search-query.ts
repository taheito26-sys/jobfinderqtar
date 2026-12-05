/**
 * Search query understanding for job-board discovery.
 *
 * The external boards are literal keyword engines: sending them "software
 * engineer jobs in Qatar" or a whole profile headline produces worse results
 * than sending "software engineer". This module cleans board noise, expands a
 * query into a small set of related titles, and keeps the original query first.
 *
 * Dependency-free so it can run in Supabase edge functions and in Vite tests.
 */
import { normalizeMultilingualText, queryVariants, titlesRelated } from "./job-synonyms.ts";
import { editDistance } from "./search-relevance.ts";

const LOCATION_PATTERN =
  "qatar|doha|al wakrah|al khor|lusail|mesaieed|dukhan|al rayyan|umm salal|al daayen|gcc|gulf";

const GENERIC_QUERY_WORDS = new Set([
  "job", "jobs", "vacancy", "vacancies", "opening", "openings", "career", "careers",
  "hiring", "recruitment", "in", "at", "for", "qatar", "doha", "wakrah", "khor",
  "lusail", "mesaieed", "dukhan", "rayyan", "salal", "daayen", "gcc", "gulf",
]);

const SENIORITY_QUALIFIERS = new Set([
  "senior", "junior", "lead", "principal", "head", "chief", "staff", "associate", "sr", "jr",
]);

const RELATED_ROLE_GROUPS: Array<{ pattern: RegExp; titles: string[] }> = [
  {
    pattern: /\b(personal trainer|fitness trainer|fitness instructor|fitness coach|gym instructor|gym trainer)\b/i,
    titles: ["personal trainer", "fitness instructor", "fitness coach", "gym instructor", "gym trainer"],
  },
  {
    pattern: /\b(solution|enterprise|cloud|infrastructure|technical|systems) architect\b/i,
    titles: ["solution architect", "enterprise architect", "cloud architect", "infrastructure architect", "technical architect"],
  },
  {
    pattern: /\b(software|full stack|frontend|front end|backend|back end|web|application) (engineer|developer)\b/i,
    titles: ["software engineer", "software developer", "full stack developer", "frontend developer", "backend developer"],
  },
  {
    pattern: /\b(data analyst|business intelligence|bi analyst|analytics)\b/i,
    titles: ["data analyst", "business intelligence analyst", "analytics specialist", "data engineer"],
  },
  {
    pattern: /\b(project|program|programme) manager\b/i,
    titles: ["project manager", "program manager", "project lead", "delivery manager"],
  },
  {
    pattern: /\b(accountant|accounting|finance|financial)\b/i,
    titles: ["accountant", "financial accountant", "general ledger accountant", "finance analyst", "accounts payable"],
  },
  {
    pattern: /\b(civil|site|structural|construction) engineer\b/i,
    titles: ["civil engineer", "site engineer", "structural engineer", "construction engineer", "project engineer"],
  },
  {
    pattern: /\b(mechanical|electrical|hvac|mep) engineer\b/i,
    titles: ["mechanical engineer", "electrical engineer", "hvac engineer", "mep engineer", "facilities engineer"],
  },
  {
    pattern: /\b(hr|human resources|recruitment|talent acquisition)\b/i,
    titles: ["hr specialist", "hr manager", "recruiter", "talent acquisition specialist", "human resources officer"],
  },
  {
    pattern: /\b(customer service|customer support|call cent\w*)\b/i,
    titles: ["customer service officer", "customer service agent", "customer service representative", "customer service executive", "customer support specialist"],
  },
  {
    pattern: /\b(office|administrative) (administrator|admin|officer|manager|assistant)\b/i,
    titles: ["office administrator", "office admin", "administrative officer", "admin officer", "office coordinator", "administrative assistant"],
  },
  {
    pattern: /\b(sales|business development|account manager)\b/i,
    titles: ["sales executive", "sales representative", "business development manager", "account manager", "sales manager"],
  },
  {
    pattern: /\b(marketing|digital marketing|social media)\b/i,
    titles: ["marketing specialist", "digital marketing specialist", "marketing manager", "social media specialist"],
  },
  {
    pattern: /\b(nurse|nursing|registered nurse)\b/i,
    titles: ["registered nurse", "staff nurse", "nurse", "clinical nurse"],
  },
  {
    pattern: /\b(teacher|instructor|lecturer)\b/i,
    titles: ["teacher", "instructor", "lecturer", "trainer"],
  },
  {
    pattern: /\b(driver|chauffeur|light vehicle driver|heavy driver)\b/i,
    titles: ["driver", "light vehicle driver", "heavy driver", "chauffeur"],
  },
  {
    pattern: /\b(security guard|security officer|security supervisor)\b/i,
    titles: ["security guard", "security officer", "security supervisor"],
  },
];

export interface SearchQueryPlan {
  raw: string;
  core: string;
  variants: string[];
  related: string[];
  cleaned: boolean;
}

const ROLE_VOCABULARY = new Set<string>([
  "engineer", "developer", "manager", "accountant", "receptionist", "administrator",
  "technician", "specialist", "consultant", "coordinator", "supervisor", "director",
  "analyst", "designer", "architect", "nurse", "driver", "teacher", "trainer",
  "secretary", "clerk", "chef", "waiter", "security", "sales", "marketing", "finance",
  "accounting", "recruiter", "programmer", "electrician", "mechanic", "plumber",
  "carpenter", "welder", "painter", "cleaner", "housekeeper", "nanny", "barista",
  "cashier", "pharmacist", "doctor", "dentist", "therapist", "physiotherapist",
  "radiographer", "technologist",
  ...RELATED_ROLE_GROUPS.flatMap((group) => group.titles.flatMap((title) => title.split(" "))),
].filter((word) => word.length >= 4));

/** Correct a single-character typo in a known job-title word (e.g. accountent). */
export function correctRoleTypos(query: string): string {
  const raw = String(query || "").trim();
  if (!raw) return "";
  const tokens = normalizeMultilingualText(raw).split(" ").filter(Boolean);
  let changed = false;
  const corrected = tokens.map((token) => {
    if (token.length < 5 || ROLE_VOCABULARY.has(token)) return token;
    let best: string | null = null;
    let bestDistance = 2;
    for (const candidate of ROLE_VOCABULARY) {
      if (Math.abs(candidate.length - token.length) > 1) continue;
      const distance = editDistance(token, candidate, 1);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = candidate;
      } else if (distance === bestDistance && best && candidate !== best) {
        // Ambiguous correction: leave the original token untouched.
        best = null;
      }
    }
    if (best && bestDistance === 1) {
      changed = true;
      return best;
    }
    return token;
  });
  return changed ? corrected.join(" ") : raw;
}

function extractLocationQuery(raw: string): string {
  const match = String(raw || "").match(new RegExp(`\\b(${LOCATION_PATTERN})\\b`, "i"));
  return match ? match[1] : "";
}

function isGenericBrowseQuery(raw: string): boolean {
  const tokens = normalizeMultilingualText(raw).split(" ").filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => GENERIC_QUERY_WORDS.has(token));
}

/** Remove location suffixes and board noise that dilute keyword search. */
export function cleanSearchQuery(raw: string): string {
  let query = String(raw || "").replace(/\s+/g, " ").trim();
  if (!query) return "";
  query = query.replace(new RegExp(`\\s+in\\s+(?:${LOCATION_PATTERN})\\s*$`, "i"), "");
  query = query.replace(new RegExp(`\\s+(?:${LOCATION_PATTERN})\\s*$`, "i"), "");
  query = query.replace(/^(?:jobs?|vacancies?|openings?|careers?)\s+in\s+/i, "");
  query = query.replace(/(?:^|\s)(?:jobs?|vacancies?|openings?|careers?|hiring|recruitment)\s*$/i, "");
  return query.replace(/\s+/g, " ").trim();
}

/** Curated related titles for common Qatar roles, capped to avoid drift. */
export function expandRelatedTitles(query: string, limit = 6): string[] {
  const normalized = normalizeMultilingualText(query);
  if (!normalized) return [];
  const roleTokens = normalized
    .split(" ")
    .filter((token) => token.length >= 2 && /^[a-z0-9]+$/i.test(token) && !SENIORITY_QUALIFIERS.has(token));
  if (roleTokens.length === 0) return [];
  const rolePhrase = roleTokens.join(" ");
  const related = new Set<string>();
  for (const group of RELATED_ROLE_GROUPS) {
    if (!group.pattern.test(rolePhrase)) continue;
    const titleTokens = new Set(group.titles.flatMap((title) => title.split(" ")));
    // Do not widen a query that contains a qualifier outside the role family
    // (e.g. "QNB sales" must stay a QNB search, not become generic sales).
    if (!roleTokens.every((token) => titleTokens.has(token))) continue;
    for (const title of group.titles) related.add(title);
  }
  return [...related].slice(0, limit);
}

/** Board-friendly abbreviations for common office titles (admin, accounting, front desk). */
export function expandRoleAbbreviations(query: string): string[] {
  const normalized = normalizeMultilingualText(query);
  if (!normalized) return [];
  const variants: string[] = [];
  if (/\badministrative\b/.test(normalized)) {
    variants.push(normalized.replace(/\badministrative\b/g, "admin"));
  }
  if (/\baccounts\b/.test(normalized)) {
    variants.push(normalized.replace(/\baccounts\b/g, "accounting"));
  }
  if (/\breceptionist\b/.test(normalized)) {
    variants.push(normalized.replace(/\breceptionist\b/g, "front desk"));
  }
  return [...new Set(variants)].filter((variant) => variant !== normalized);
}

const BOARD_DOMAIN_KEYWORDS: Array<{ pattern: RegExp; keywords: string[] }> = [
  { pattern: /\b(administrative|administration|office|executive assistant|reception\w*|secretary|front desk)\b/, keywords: ["admin", "office"] },
  { pattern: /\b(finance|financial|account\w*|treasury|payroll|receivable|audit\w*|budget\w*)\b/, keywords: ["finance", "accounting"] },
  { pattern: /\b(hr|human resources|recruit\w*|talent)\b/, keywords: ["hr", "recruitment"] },
  { pattern: /\b(sales|commercial|business development)\b/, keywords: ["sales", "commercial"] },
  { pattern: /\b(customer service|customer support|call cent\w*)\b/, keywords: ["customer service"] },
  { pattern: /\b(marketing|communication)\b/, keywords: ["marketing"] },
];

const BOARD_HEAD_WORDS = new Set([
  "assistant", "officer", "coordinator", "analyst", "executive", "administrator",
  "manager", "receptionist", "specialist", "secretary", "clerk",
]);

/**
 * Broader keywords used only for discovery on literal keyword boards.
 * Final relevance still scores results against the full title variants, so a
 * broad "assistant" query cannot admit a dental-assistant listing.
 */
export function expandBoardKeywords(query: string, limit = 4): string[] {
  const core = cleanSearchQuery(query) || String(query || "").trim();
  const normalized = normalizeMultilingualText(core);
  if (!normalized) return [];
  const keywords = new Set<string>(expandRoleAbbreviations(normalized));
  for (const group of BOARD_DOMAIN_KEYWORDS) {
    if (group.pattern.test(normalized)) {
      group.keywords.forEach((keyword) => keywords.add(keyword));
    }
  }
  const tokens = normalized.split(" ").filter(Boolean);
  const head = tokens[tokens.length - 1];
  if (head && BOARD_HEAD_WORDS.has(head)) keywords.add(head);
  keywords.delete(normalized);
  return [...keywords].slice(0, Math.max(0, limit));
}

/**
 * Build the keyword set sent to external boards.
 * Priority: cleaned query / Arabic translation, then related titles, then
 * closely related profile titles. This prevents a long profile from hijacking
 * a specific search while still letting a profile widen a generic query.
 */
export function buildSearchQueryPlan(
  raw: string,
  options: { profileTitles?: string[]; limit?: number; location?: string } = {},
): SearchQueryPlan {
  const rawTrimmed = String(raw || "").replace(/\s+/g, " ").trim();
  const cleanedQuery = cleanSearchQuery(rawTrimmed);
  const browse = !cleanedQuery && isGenericBrowseQuery(rawTrimmed);
  const fallbackLocation = extractLocationQuery(rawTrimmed) || String(options.location || "").trim() || "Qatar";
  const core = correctRoleTypos(cleanedQuery || (browse ? fallbackLocation : rawTrimmed)) || rawTrimmed;
  const baseVariants = queryVariants(core);
  const related = expandRelatedTitles(core);
  const candidates = new Map<string, { value: string; score: number }>();

  const add = (value: string, score: number) => {
    const trimmed = String(value || "").trim();
    if (!trimmed) return;
    const key = normalizeMultilingualText(trimmed);
    if (!key) return;
    const existing = candidates.get(key);
    if (!existing || score > existing.score) {
      candidates.set(key, { value: trimmed, score });
    }
  };

  baseVariants.forEach((variant, index) => {
    add(variant, variant === core ? 100 : 90 - index);
  });
  expandRoleAbbreviations(core).forEach((variant, index) => add(variant, 88 - index));
  // The boards title HR roles both ways; "HR" alone must also reach
  // "Human Resources Manager" listings that never contain the acronym.
  const expandedAcronym = core.replace(/\bhr\b/i, "human resources").toLowerCase();
  if (expandedAcronym !== core) add(expandedAcronym, 95);
  related.forEach((title, index) => add(title, 80 - index));

  for (const title of options.profileTitles ?? []) {
    const trimmed = String(title || "").trim();
    if (!trimmed) continue;
    // Only add profile titles that are genuinely close to this query.
    if (!titlesRelated(core, trimmed)) continue;
    add(trimmed, 70);
  }

  if (candidates.size === 0) add(core, 100);

  const variants = [...candidates.values()]
    .sort((a, b) => b.score - a.score || a.value.localeCompare(b.value))
    .slice(0, Math.max(1, options.limit ?? 6))
    .map((entry) => entry.value);

  return {
    raw: rawTrimmed,
    core,
    variants,
    related,
    cleaned: core !== rawTrimmed,
  };
}
