/**
 * In-feed search relevance.
 *
 * The feed used to treat every search as an AND of exact tokens across the
 * whole job blob. That misses typos ("accountent"), gives no extra credit to a
 * title hit, and cannot rank a good title match above a description mention.
 * This module adds field weights, phrase matching, exclusions and a small
 * Levenshtein tolerance while keeping the old AND semantics for query terms.
 *
 * Dependency-free and shared with the edge-function synonym dictionary.
 */
import { normalizeMultilingualText, queryVariants } from "./job-synonyms.ts";

export interface SearchableJob {
  title?: string | null;
  company?: string | null;
  location?: string | null;
  description?: string | null;
  requirements?: unknown;
}

export interface ParsedSearchQuery {
  tokens: string[];
  phrases: string[];
  excluded: string[];
}

export interface JobSearchRelevance {
  matched: boolean;
  score: number;
  titleMatch: boolean;
  fuzzy: boolean;
  matchedTokens: string[];
}

const EMPTY_RELEVANCE: JobSearchRelevance = {
  matched: false,
  score: 0,
  titleMatch: false,
  fuzzy: false,
  matchedTokens: [],
};

const STOP_WORDS = new Set([
  "the", "and", "of", "in", "at", "for", "to", "a", "an", "with", "on", "by", "from",
]);

// Role words must be evidenced by the job itself (title, requirements or
// description), not by a company name like "Candidzone HR Solutions".
const ROLE_QUERY_WORDS = new Set([
  "hr", "human", "resources", "recruiter", "recruitment", "talent", "acquisition",
  "manager", "management", "specialist", "officer", "assistant", "executive",
  "engineer", "engineering", "developer", "architect", "architecture", "accountant",
  "accounting", "analyst", "consultant", "coordinator", "supervisor", "director",
  "nurse", "nursing", "driver", "teacher", "trainer", "sales", "marketing", "finance",
  "financial", "security", "chef", "waiter", "cashier", "receptionist", "administrator",
  "technician", "designer", "programmer", "electrician", "mechanic", "plumber",
  "carpenter", "welder", "painter", "cleaner", "housekeeper", "nanny", "barista",
  "pharmacist", "doctor", "dentist", "therapist", "physiotherapist", "radiographer",
  "technologist", "intern", "lead", "senior", "junior",
]);

function isRoleQueryToken(token: string): boolean {
  return ROLE_QUERY_WORDS.has(token);
}

/** Parse quotes, -exclusions and ordinary terms. */
export function parseSearchQuery(raw: string): ParsedSearchQuery {
  const phrases: string[] = [];
  const excluded: string[] = [];
  const withoutPhrases = String(raw || "").replace(/"([^"]+)"/g, (_match, phrase: string) => {
    if (String(phrase).trim()) phrases.push(String(phrase).trim());
    return " ";
  });
  const tokens: string[] = [];
  for (const token of withoutPhrases.split(/\s+/).filter(Boolean)) {
    if (token.startsWith("-") && token.length > 1) {
      excluded.push(token.slice(1));
    } else {
      tokens.push(token);
    }
  }
  return { tokens, phrases, excluded };
}

/** Bounded edit distance (adjacent transpositions count as one); returns maxDistance + 1 when clearly apart. */
export function editDistance(left: string, right: string, maxDistance = 2): number {
  if (left === right) return 0;
  if (Math.abs(left.length - right.length) > maxDistance) return maxDistance + 1;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  let beforePrevious: number[] | null = null;
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    let rowMinimum = i;
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      let value = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + cost,
      );
      if (
        beforePrevious
        && i > 1
        && j > 1
        && left[i - 1] === right[j - 2]
        && left[i - 2] === right[j - 1]
      ) {
        value = Math.min(value, beforePrevious[j - 2] + 1);
      }
      current.push(value);
      rowMinimum = Math.min(rowMinimum, value);
    }
    if (rowMinimum > maxDistance) return maxDistance + 1;
    beforePrevious = previous;
    previous = current;
  }
  return previous[right.length];
}

function tokenMatch(queryToken: string, textToken: string): { matched: boolean; fuzzy: boolean } {
  if (queryToken === textToken) return { matched: true, fuzzy: false };
  // Prefix search: "account" should hit "accountant", "senior" should hit "seniority".
  if (queryToken.length >= 3 && textToken.startsWith(queryToken)) {
    return { matched: true, fuzzy: false };
  }
  if (textToken.length >= 3 && queryToken.startsWith(textToken) && textToken.length >= queryToken.length - 2) {
    return { matched: true, fuzzy: false };
  }
  // Typo tolerance only for meaningful words, and tighter for short words.
  if (queryToken.length >= 4 && textToken.length >= 4) {
    const maxDistance = queryToken.length >= 8 ? 2 : 1;
    if (editDistance(queryToken, textToken, maxDistance) <= maxDistance) {
      return { matched: true, fuzzy: true };
    }
  }
  return { matched: false, fuzzy: false };
}

function normalizeTokens(value: string): string[] {
  return normalizeMultilingualText(value)
    .split(" ")
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
}

function requirementText(job: SearchableJob): string {
  const requirements = job.requirements;
  if (Array.isArray(requirements)) return requirements.join(" ");
  return String(requirements || "");
}

function scoreSingleVariant(job: SearchableJob, variant: string): JobSearchRelevance {
  const parsed = parseSearchQuery(variant);
  const fields = [
    { kind: "title", text: normalizeMultilingualText(String(job.title || "")), weight: 5 },
    { kind: "company", text: normalizeMultilingualText(String(job.company || "")), weight: 2 },
    { kind: "location", text: normalizeMultilingualText(String(job.location || "")), weight: 3 },
    { kind: "requirements", text: normalizeMultilingualText(requirementText(job)), weight: 1.5 },
    { kind: "description", text: normalizeMultilingualText(String(job.description || "")), weight: 1 },
  ];
  const allText = fields.map((field) => field.text).filter(Boolean).join(" ");
  if (!allText) return EMPTY_RELEVANCE;

  for (const term of parsed.excluded) {
    const normalizedTerm = normalizeMultilingualText(term);
    if (normalizedTerm && allText.includes(normalizedTerm)) return EMPTY_RELEVANCE;
  }

  let phraseScore = 0;
  for (const phrase of parsed.phrases) {
    const normalizedPhrase = normalizeMultilingualText(phrase);
    if (!normalizedPhrase) continue;
    if (fields[0].text.includes(normalizedPhrase)) phraseScore += 25;
    else if (fields[1].text.includes(normalizedPhrase) || fields[2].text.includes(normalizedPhrase)) phraseScore += 15;
    else if (allText.includes(normalizedPhrase)) phraseScore += 8;
    else return EMPTY_RELEVANCE;
  }

  const tokens = [...new Set(parsed.tokens.flatMap((token) => normalizeTokens(token)))];
  if (tokens.length === 0) {
    if (parsed.phrases.length === 0) {
      return { matched: true, score: 0, titleMatch: false, fuzzy: false, matchedTokens: [] };
    }
    return {
      matched: true,
      score: Math.min(100, 55 + phraseScore),
      titleMatch: phraseScore >= 25,
      fuzzy: false,
      matchedTokens: [],
    };
  }

  let totalWeight = 0;
  let titleHits = 0;
  let fuzzy = false;
  const matchedTokens: string[] = [];

  for (const token of tokens) {
    const roleToken = isRoleQueryToken(token);
    let bestWeight = 0;
    let tokenFuzzy = false;
    for (const field of fields) {
      if (!field.text) continue;
      // A company name such as "Candidzone HR Solutions" must not satisfy the
      // "HR" role word; location likewise. Non-role qualifiers (QNB, Doha) may.
      if (roleToken && (field.kind === "company" || field.kind === "location")) continue;
      const fieldTokens = field.text.split(" ").filter(Boolean);
      let fieldFuzzy = false;
      const hit = fieldTokens.some((fieldToken) => {
        const result = tokenMatch(token, fieldToken);
        if (result.matched && result.fuzzy) fieldFuzzy = true;
        return result.matched;
      });
      if (hit) {
        bestWeight = field.weight;
        tokenFuzzy = fieldFuzzy;
        break;
      }
    }
    if (bestWeight === 0) return EMPTY_RELEVANCE;
    totalWeight += bestWeight;
    if (bestWeight === 5) titleHits += 1;
    if (tokenFuzzy) fuzzy = true;
    matchedTokens.push(token);
  }

  const coverage = totalWeight / (5 * tokens.length);
  const titleCoverage = titleHits / tokens.length;
  let score = 15 + coverage * 45 + titleCoverage * 25 + phraseScore;
  const fullQuery = normalizeMultilingualText(parsed.tokens.join(" "));
  if (fullQuery && fields[0].text.includes(fullQuery)) score += 15;
  if (fuzzy) score -= 6;
  score = Math.round(Math.max(1, Math.min(100, score)));

  return {
    matched: true,
    score,
    titleMatch: titleHits > 0,
    fuzzy,
    matchedTokens,
  };
}

/**
 * Score a job against a query. Arabic queries are evaluated through both the
 * English translation and the original Arabic variant; the best match wins.
 */
export function scoreJobSearchRelevance(job: SearchableJob, query: string): JobSearchRelevance {
  const raw = String(query || "").trim();
  if (!raw) return { matched: true, score: 0, titleMatch: false, fuzzy: false, matchedTokens: [] };

  let best = EMPTY_RELEVANCE;
  for (const variant of queryVariants(raw)) {
    const result = scoreSingleVariant(job, variant);
    if (result.matched && result.score > best.score) best = result;
  }
  return best;
}
