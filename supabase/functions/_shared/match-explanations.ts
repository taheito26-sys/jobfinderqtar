/**
 * Explainable job-match scoring.
 *
 * Two modes share one output shape:
 *  - `rules`: a deterministic scorer that works without an AI key. Every
 *    component carries a human-readable explanation, evidence and weight.
 *  - `ai`: wraps the AI scorer's component scores with the same weights and
 *    per-component explanations so the UI can explain an AI score too.
 *
 * Dependency-free: imported by the score-job edge function (Deno) and by the
 * React client (Vite).
 */
import {
  hasArabic,
  normalizeMultilingualText,
  textContainsTerm,
  titlesRelated,
} from './job-synonyms.ts';

export const MATCH_WEIGHTS = {
  hard_requirements: 25,
  skill_overlap: 20,
  title_relevance: 10,
  seniority_fit: 10,
  industry_fit: 8,
  location_fit: 10,
  compensation_fit: 7,
  language_fit: 5,
  work_auth_fit: 5,
} as const;

export type ScoreComponentKey = keyof typeof MATCH_WEIGHTS;

export const MATCH_COMPONENT_LABELS: Record<ScoreComponentKey, string> = {
  hard_requirements: 'Hard Requirements',
  skill_overlap: 'Skill Overlap',
  title_relevance: 'Title Relevance',
  seniority_fit: 'Seniority Fit',
  industry_fit: 'Industry Fit',
  location_fit: 'Location Fit',
  compensation_fit: 'Compensation Fit',
  language_fit: 'Language Fit',
  work_auth_fit: 'Work Auth Fit',
};

export type MatchStatus = 'strength' | 'neutral' | 'gap';

export interface MatchComponentExplanation {
  key: ScoreComponentKey;
  label: string;
  score: number;
  weight: number;
  weighted: number;
  explanation: string;
  evidence: string[];
  status: MatchStatus;
}

export interface MatchExplanation {
  version: 1;
  method: 'ai' | 'rules';
  overall: number;
  recommendation: 'apply' | 'review' | 'skip';
  summary: string;
  components: MatchComponentExplanation[];
  reasons: string[];
  gaps: string[];
  blockers: string[];
  computed_at?: string;
}

export interface MatchJobInput {
  title?: string | null;
  company?: string | null;
  location?: string | null;
  remote_type?: string | null;
  seniority_level?: string | null;
  industry?: string | null;
  employment_type?: string | null;
  salary_min?: number | null;
  salary_max?: number | null;
  salary_currency?: string | null;
  description?: string | null;
  requirements?: unknown;
  nice_to_haves?: unknown;
}

export interface MatchProfileInput {
  headline?: string | null;
  summary?: string | null;
  location?: string | null;
  country?: string | null;
  remote_preference?: string | null;
  visa_status?: string | null;
  work_authorization?: string | null;
  languages?: unknown;
  desired_seniority?: string | null;
  desired_salary_min?: number | null;
  desired_salary_max?: number | null;
  desired_salary_currency?: string | null;
  desired_titles?: unknown;
  desired_industries?: unknown;
  skills?: Array<string | { skill_name?: string | null }> | null;
  years_experience?: number | null;
}

const QAR_MINIMUM_WAGE = 1800;

function clamp(value: number): number {
  return Math.max(0, Math.min(100, Math.round(Number.isFinite(value) ? value : 0)));
}

function statusFor(score: number): MatchStatus {
  if (score >= 70) return 'strength';
  if (score <= 45) return 'gap';
  return 'neutral';
}

function asStrings(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item ?? '').trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value.split(/[,;|]/).map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function profileSkills(profile: MatchProfileInput): string[] {
  if (!Array.isArray(profile.skills)) return [];
  return profile.skills
    .map((skill) => (typeof skill === 'string' ? skill : skill?.skill_name))
    .map((skill) => String(skill ?? '').trim())
    .filter(Boolean);
}

function profileHaystack(profile: MatchProfileInput): string {
  return [
    profile.headline,
    profile.summary,
    profile.location,
    profile.country,
    profile.work_authorization,
    profile.visa_status,
    asStrings(profile.desired_titles).join(' '),
    asStrings(profile.languages).join(' '),
    profileSkills(profile).join(' '),
  ].filter(Boolean).join(' ');
}

function jobHaystack(job: MatchJobInput): string {
  return [
    job.title,
    job.company,
    job.location,
    job.industry,
    job.seniority_level,
    job.employment_type,
    job.description,
    asStrings(job.requirements).join(' '),
    asStrings(job.nice_to_haves).join(' '),
  ].filter(Boolean).join(' ');
}

/**
 * Some boards put whole paragraphs in `requirements`. Treat those as clauses
 * (split on sentences/bullets) and drop headings, so one long paragraph does
 * not count as eight separate "requirements" the candidate failed.
 */
function requirementSignals(job: MatchJobInput): string[] {
  const raw = asStrings(job.requirements);
  const clauses = raw.flatMap((requirement) =>
    requirement.length > 160
      ? requirement.split(/[.;•\n]+/).map((part) => part.trim())
      : [requirement]
  );
  return clauses
    .map((clause) => clause.replace(/\s+/g, ' ').trim())
    .filter((clause) => clause.length >= 3 && clause.length <= 160)
    .filter((clause) => !/^(job title|key responsibilities|responsibilities|about (us|the (role|company))|description)\b/i.test(clause))
    // Long descriptive sentences ("Develop customized exercise programs") are
    // duties, not hard requirements. Keep short skill tokens and clauses that
    // actually state a requirement.
    .filter((clause) => clause.length <= 60
      || /(must|required?|minimum|at least|years?|degree|diploma|certif|licen|proficien|experience|knowledge|ability|holder|fluent|qid|visa|bachelor|master)/i.test(clause));
}

function parseYearsExperience(profile: MatchProfileInput): number {
  if (typeof profile.years_experience === 'number' && profile.years_experience > 0) {
    return profile.years_experience;
  }
  const text = normalizeMultilingualText(profile.summary || '');
  const match = text.match(/(\d+(?:\.\d+)?)\s*\+?\s*(?:years?|yrs?)/i);
  return match ? Number(match[1]) : 0;
}

const LEVELS = ['intern', 'entry', 'junior', 'mid', 'senior', 'lead', 'manager', 'director', 'vp'];

function detectLevel(text: string): number {
  const normalized = normalizeMultilingualText(text);
  if (!normalized) return -1;
  const checks: Array<[number, RegExp]> = [
    [0, /\bintern(ship)?\b/],
    [1, /\bentry[ -]?level\b/],
    [2, /\bjunior\b|\bjr\b/],
    [3, /\bmid[ -]?level\b|\bmid\b/],
    [4, /\bsenior\b|\bsr\b/],
    [5, /\blead\b|\bprincipal\b|\bstaff\b/],
    [6, /\bmanager\b|\bmanagement\b|\bhead\b/],
    [7, /\bdirector\b/],
    [8, /\bvp\b|\bvice president\b/],
  ];
  for (const [level, pattern] of checks) {
    if (pattern.test(normalized)) return level;
  }
  return -1;
}

function requirementIsMet(requirement: string, profile: MatchProfileInput): boolean {
  const req = normalizeMultilingualText(requirement);
  if (!req) return true;
  const haystack = normalizeMultilingualText(profileHaystack(profile));
  if (!haystack) return false;
  if (textContainsTerm(haystack, requirement)) return true;

  const yearsMatch = requirement.match(/(\d+)\s*\+?\s*(?:years?|yrs?)/i);
  if (yearsMatch) {
    const required = Number(yearsMatch[1]);
    const years = parseYearsExperience(profile);
    return years > 0 && years >= required;
  }

  const tokens = req.split(' ').filter((token) => token.length >= 3);
  if (tokens.length === 0) return false;
  const haystackTokens = new Set(haystack.split(' '));
  const matched = tokens.filter((token) => haystackTokens.has(token)).length;
  return matched / tokens.length >= 0.6;
}

function titleComponent(job: MatchJobInput, profile: MatchProfileInput) {
  const desired = asStrings(profile.desired_titles);
  const targets = desired.length > 0 ? desired : [profile.headline || ''].filter(Boolean);
  const jobTitle = String(job.title || '').trim();
  if (!jobTitle || targets.length === 0) {
    return {
      score: 50,
      explanation: 'No target titles on your profile yet, so title fit is scored neutral.',
      evidence: [],
    };
  }
  let best = 0;
  let bestTarget = '';
  for (const target of targets) {
    if (titlesRelated(jobTitle, target)) {
      const jobNorm = normalizeMultilingualText(jobTitle);
      const targetNorm = normalizeMultilingualText(target);
      const exact = jobNorm === targetNorm;
      const contains = jobNorm.includes(targetNorm) || targetNorm.includes(jobNorm);
      const score = exact ? 100 : contains ? 90 : 80;
      if (score > best) {
        best = score;
        bestTarget = target;
      }
    }
  }
  if (best > 0) {
    return {
      score: best,
      explanation: `“${jobTitle}” matches your target title “${bestTarget}”${hasArabic(jobTitle) ? ' (Arabic title translated)' : ''}.`,
      evidence: [bestTarget],
    };
  }
  return {
    score: 30,
    explanation: `“${jobTitle}” does not line up with your target titles (${targets.slice(0, 3).join(', ')}).`,
    evidence: [],
  };
}

function skillsComponent(job: MatchJobInput, profile: MatchProfileInput) {
  const skills = profileSkills(profile);
  const requirements = requirementSignals(job);
  const text = normalizeMultilingualText(jobHaystack(job));
  const matchedSkills = skills.filter((skill) => textContainsTerm(text, skill));
  if (skills.length === 0) {
    return {
      score: 50,
      explanation: 'Add skills to your profile to get a skill-overlap score.',
      evidence: [],
    };
  }
  if (requirements.length === 0) {
    const score = clamp(50 + Math.min(50, matchedSkills.length * 10));
    return {
      score,
      explanation: matchedSkills.length > 0
        ? `The description mentions ${matchedSkills.length} of your skills: ${matchedSkills.slice(0, 5).join(', ')}.`
        : 'None of your listed skills appear in the job description.',
      evidence: matchedSkills.slice(0, 6),
    };
  }
  const met = requirements.filter((requirement) => requirementIsMet(requirement, profile));
  const requirementCoverage = met.length / requirements.length;
  const mentionCoverage = Math.min(1, matchedSkills.length / 5);
  const score = clamp(requirementCoverage * 70 + mentionCoverage * 30);
  return {
    score,
    explanation: `${met.length} of ${requirements.length} listed requirements are covered by your profile${matchedSkills.length ? `; matched skills: ${matchedSkills.slice(0, 4).join(', ')}` : ''}.`,
    evidence: matchedSkills.slice(0, 6),
  };
}

function hardRequirementsComponent(job: MatchJobInput, profile: MatchProfileInput) {
  const requirements = requirementSignals(job);
  if (requirements.length === 0) {
    return {
      score: 50,
      explanation: 'This listing does not state explicit requirements, so hard-requirement fit is neutral.',
      evidence: [],
    };
  }
  const met = requirements.filter((requirement) => requirementIsMet(requirement, profile));
  const missing = requirements.filter((requirement) => !met.includes(requirement));
  const score = clamp((met.length / requirements.length) * 100);
  return {
    score,
    explanation: `${met.length} of ${requirements.length} requirements are evidenced in your profile${missing.length ? `. Missing: ${missing.slice(0, 2).join('; ')}` : '.'}`,
    evidence: met.slice(0, 5),
    missing,
  };
}

function seniorityComponent(job: MatchJobInput, profile: MatchProfileInput) {
  const jobLevel = detectLevel(`${job.title || ''} ${job.seniority_level || ''}`);
  const profileLevel = detectLevel(`${profile.desired_seniority || ''} ${profile.headline || ''}`);
  const years = parseYearsExperience(profile);
  if (jobLevel < 0) {
    const score = years >= 8 ? 85 : years >= 5 ? 80 : years >= 3 ? 70 : 50;
    return {
      score,
      explanation: years > 0
        ? `The listing does not name a seniority level; with about ${years} years of experience this is a reasonable fit.`
        : 'The listing does not name a seniority level, so seniority fit is neutral.',
      evidence: [],
    };
  }
  if (profileLevel < 0) {
    return {
      score: 50,
      explanation: 'Add a desired seniority level to your profile for a sharper seniority fit.',
      evidence: [],
    };
  }
  const difference = jobLevel - profileLevel;
  if (difference === 0) {
    return { score: 90, explanation: 'The job level matches your desired seniority.', evidence: [] };
  }
  if (Math.abs(difference) === 1) {
    return {
      score: 70,
      explanation: difference > 0
        ? 'The role is one level above your stated seniority — a stretch but plausible.'
        : 'The role is one level below your stated seniority.',
      evidence: [],
    };
  }
  return {
    score: difference > 0 ? 35 : 60,
    explanation: difference > 0
      ? 'The role is more senior than your stated level, which usually means stricter experience requirements.'
      : 'The role is more junior than your stated level.',
    evidence: [],
  };
}

function industryComponent(job: MatchJobInput, profile: MatchProfileInput) {
  const industries = asStrings(profile.desired_industries);
  const jobIndustry = String(job.industry || '').trim();
  const text = normalizeMultilingualText(jobHaystack(job));
  if (industries.length === 0) {
    return {
      score: 50,
      explanation: 'Add preferred industries to your profile to score industry fit.',
      evidence: [],
    };
  }
  const matched = industries.filter((industry) => textContainsTerm(text, industry));
  if (matched.length > 0) {
    return {
      score: 90,
      explanation: `This role sits in one of your target industries (${matched.slice(0, 2).join(', ')}).`,
      evidence: matched.slice(0, 3),
    };
  }
  if (!jobIndustry) {
    return {
      score: 50,
      explanation: 'The listing does not state an industry, so industry fit is neutral.',
      evidence: [],
    };
  }
  return {
    score: 40,
    explanation: `The listing is in “${jobIndustry}”, which is not among your preferred industries.`,
    evidence: [],
  };
}

function locationComponent(job: MatchJobInput, profile: MatchProfileInput) {
  const jobLocation = normalizeMultilingualText(job.location || '');
  const remoteType = String(job.remote_type || '').toLowerCase();
  const remotePreference = String(profile.remote_preference || '').toLowerCase();
  if (remoteType === 'remote' && ['remote', 'flexible', ''].includes(remotePreference)) {
    return { score: 100, explanation: 'Remote role that matches your remote preference.', evidence: [] };
  }
  if (remoteType === 'hybrid' && remotePreference !== 'onsite') {
    return { score: 85, explanation: 'Hybrid role that fits your flexible/remote preference.', evidence: [] };
  }
  if (remoteType === 'onsite' && remotePreference === 'remote') {
    return { score: 30, explanation: 'On-site role, but you prefer remote work.', evidence: [] };
  }
  if (!jobLocation) {
    return { score: 50, explanation: 'The listing does not state a location.', evidence: [] };
  }
  const country = normalizeMultilingualText(profile.country || '');
  const city = normalizeMultilingualText(profile.location || '');
  if (country && jobLocation.includes(country)) {
    return { score: 95, explanation: `The role is in ${profile.country}, your current country.`, evidence: [] };
  }
  if (city && city.split(' ').some((token) => token.length >= 3 && jobLocation.includes(token))) {
    return { score: 95, explanation: `The role is in or near ${profile.location}.`, evidence: [] };
  }
  if (jobLocation.includes('qatar') || jobLocation.includes('doha')) {
    return {
      score: 45,
      explanation: 'The role is in Qatar, which would require relocation based on your profile location.',
      evidence: [],
    };
  }
  return { score: 55, explanation: 'The role is outside your current location and remote status is unclear.', evidence: [] };
}

function compensationComponent(job: MatchJobInput, profile: MatchProfileInput) {
  const min = typeof job.salary_min === 'number' ? job.salary_min : null;
  const max = typeof job.salary_max === 'number' ? job.salary_max : null;
  if (min === null && max === null) {
    return { score: 50, explanation: 'No salary is listed, so compensation fit is neutral.', evidence: [] };
  }
  const jobCurrency = String(job.salary_currency || 'QAR').toUpperCase();
  const profileCurrency = String(profile.desired_salary_currency || 'QAR').toUpperCase();
  if (jobCurrency !== profileCurrency) {
    return {
      score: 50,
      explanation: `The salary is in ${jobCurrency} while your target is in ${profileCurrency}; no currency conversion is applied.`,
      evidence: [],
    };
  }
  const floor = Number(profile.desired_salary_min || 0);
  const high = max ?? min ?? 0;
  const low = min ?? max ?? 0;
  if (jobCurrency === 'QAR' && high < QAR_MINIMUM_WAGE) {
    return {
      score: 10,
      explanation: `The listed pay (QAR ${low.toLocaleString()}–${high.toLocaleString()}/month) is below the QAR ${QAR_MINIMUM_WAGE.toLocaleString()} minimum wage.`,
      evidence: [],
      blocker: 'Pay is below the Qatar minimum wage (QAR 1,800/month).',
    };
  }
  if (floor <= 0) {
    return {
      score: 50,
      explanation: 'Add a minimum salary to your profile to score compensation fit.',
      evidence: [],
    };
  }
  if (high < floor) {
    return {
      score: 20,
      explanation: `The top of the range (${jobCurrency} ${high.toLocaleString()}/month) is below your ${profileCurrency} ${floor.toLocaleString()} target.`,
      evidence: [],
    };
  }
  if (low >= floor) {
    return {
      score: 95,
      explanation: `The range starts at ${jobCurrency} ${low.toLocaleString()}/month, at or above your target.`,
      evidence: [],
    };
  }
  return {
    score: 60,
    explanation: `The range (${jobCurrency} ${low.toLocaleString()}–${high.toLocaleString()}/month) straddles your ${profileCurrency} ${floor.toLocaleString()} target.`,
    evidence: [],
  };
}

function languageComponent(job: MatchJobInput, profile: MatchProfileInput) {
  const text = normalizeMultilingualText(jobHaystack(job));
  const languages = asStrings(profile.languages).map((language) => normalizeMultilingualText(language));
  const hasArabic = languages.some((language) => language.includes('arabic') || language.includes('عربي'));
  const hasEnglish = languages.some((language) => language.includes('english') || language.includes('انجليزي'));
  const arabicRequired = /(arabic|العربيه).{0,24}(required|mandatory|fluent|مطلوب)/.test(text)
    || /(required|fluent|مطلوب).{0,24}(arabic|العربيه)/.test(text);
  const englishRequired = /(english|الانجليزيه).{0,24}(required|mandatory|fluent|مطلوب)/.test(text)
    || /(required|fluent|مطلوب).{0,24}(english|الانجليزيه)/.test(text);
  if (!arabicRequired && !englishRequired) {
    return { score: 60, explanation: 'No explicit language requirement is stated.', evidence: [] };
  }
  if (arabicRequired && !hasArabic) {
    return { score: 35, explanation: 'The listing requires Arabic, which is not listed in your profile languages.', evidence: [] };
  }
  if (englishRequired && !hasEnglish) {
    return { score: 40, explanation: 'The listing requires English, which is not listed in your profile languages.', evidence: [] };
  }
  return { score: 95, explanation: 'Your listed languages cover the requirement.', evidence: [] };
}

function workAuthComponent(job: MatchJobInput, profile: MatchProfileInput) {
  const text = normalizeMultilingualText(jobHaystack(job));
  const candidate = normalizeMultilingualText(profileHaystack(profile));
  const qatariOnly = /qatari (nationals?|citizens?) only|qataris only|للمواطنين القطريين|قطريين فقط/.test(text);
  const gccOnly = /gcc nationals? only|خليجيين فقط/.test(text);
  const qidRequired = /valid qid|transferable visa|valid visa|اقامه ساريه|تاشيره قابله للنقل/.test(text);
  const sponsorship = /visa sponsorship|sponsorship available|توفير تاشيره/.test(text);
  const noSponsorship = /no visa sponsorship|visa sponsorship (is )?not available|لا يوجد توفير تاشيره/.test(text);
  const candidateQatari = /qatari|قطري/.test(candidate);
  const candidateQid = /qid|transferable|valid visa|اقامه/.test(candidate);

  if (qatariOnly && !candidateQatari) {
    return {
      score: 0,
      explanation: 'The listing is restricted to Qatari nationals, which your profile does not indicate.',
      evidence: [],
      blocker: 'Qatari nationals only — your profile does not indicate Qatari nationality.',
    };
  }
  if (gccOnly && !candidateQatari && !/gcc|خليجي/.test(candidate)) {
    return {
      score: 15,
      explanation: 'The listing is restricted to GCC nationals.',
      evidence: [],
      blocker: 'GCC nationals only — your profile does not indicate GCC nationality.',
    };
  }
  if (qidRequired) {
    return candidateQid
      ? { score: 90, explanation: 'You have a valid QID/transferable visa, which the listing requires.', evidence: [] }
      : {
        score: 45,
        explanation: 'The listing requires a valid QID or transferable visa, which is not confirmed on your profile.',
        evidence: [],
      };
  }
  if (noSponsorship && !candidateQid) {
    return {
      score: 25,
      explanation: 'The listing does not sponsor visas and no existing QID is shown on your profile.',
      evidence: [],
      blocker: 'No visa sponsorship and no confirmed QID/transferable visa.',
    };
  }
  if (sponsorship) {
    return { score: 85, explanation: 'The employer offers visa sponsorship.', evidence: [] };
  }
  return { score: 60, explanation: 'No explicit work-authorisation requirement is stated.', evidence: [] };
}

function defaultExplanation(key: ScoreComponentKey, score: number): string {
  const label = MATCH_COMPONENT_LABELS[key];
  if (score >= 85) return `${label} is a strong match.`;
  if (score >= 70) return `${label} is a good match.`;
  if (score >= 50) return `${label} is a moderate fit.`;
  if (score >= 30) return `${label} is a weak fit.`;
  return `${label} is a significant gap.`;
}

export function buildExplanationFromScores(
  scores: Partial<Record<ScoreComponentKey | `${ScoreComponentKey}_score`, number | null | undefined>>,
  options: {
    method: 'ai' | 'rules';
    componentReasons?: Partial<Record<ScoreComponentKey, string>> | null;
    componentEvidence?: Partial<Record<ScoreComponentKey, string[]>> | null;
    reasons?: string[];
    gaps?: string[];
    blockers?: string[];
    summary?: string;
    recommendation?: 'apply' | 'review' | 'skip';
  },
): MatchExplanation {
  const components: MatchComponentExplanation[] = (Object.keys(MATCH_WEIGHTS) as ScoreComponentKey[]).map((key) => {
    // AI responses use `skill_overlap_score`; deterministic scores use
    // `skill_overlap`. Accept both so callers can pass either shape.
    const rawScore = scores[key] ?? scores[`${key}_score` as `${ScoreComponentKey}_score`];
    const score = clamp(Number(rawScore ?? 50));
    const weight = MATCH_WEIGHTS[key];
    return {
      key,
      label: MATCH_COMPONENT_LABELS[key],
      score,
      weight,
      weighted: Math.round(score * weight) / 100,
      explanation: options.componentReasons?.[key] || defaultExplanation(key, score),
      evidence: options.componentEvidence?.[key] || [],
      status: statusFor(score),
    };
  });
  const overall = clamp(components.reduce((sum, component) => sum + component.score * component.weight, 0) / 100);
  const blockers = options.blockers || [];
  const recommendation = options.recommendation
    || (blockers.length > 0 ? 'skip' : overall >= 75 ? 'apply' : overall >= 50 ? 'review' : 'skip');
  const strengths = components.filter((component) => component.status === 'strength');
  const gaps = options.gaps || components.filter((component) => component.status === 'gap').map((component) => component.label);
  const reasons = options.reasons || strengths.slice(0, 4).map((component) => component.explanation);
  const summary = options.summary
    || `${overall}/100 — ${recommendation === 'apply' ? 'strong fit' : recommendation === 'review' ? 'worth reviewing' : 'weak fit'}.`
      + (strengths.length ? ` Strongest: ${strengths.slice(0, 2).map((component) => component.label).join(', ')}.` : '')
      + (gaps.length ? ` Gaps: ${gaps.slice(0, 2).join(', ')}.` : '');
  return {
    version: 1,
    method: options.method,
    overall,
    recommendation,
    summary,
    components,
    reasons,
    gaps,
    blockers,
    computed_at: new Date().toISOString(),
  };
}

/** Deterministic, explanation-first scoring that needs no AI key. */
export function explainMatchWithRules(job: MatchJobInput, profile: MatchProfileInput): MatchExplanation {
  const hard = hardRequirementsComponent(job, profile);
  const skills = skillsComponent(job, profile);
  const title = titleComponent(job, profile);
  const seniority = seniorityComponent(job, profile);
  const industry = industryComponent(job, profile);
  const location = locationComponent(job, profile);
  const compensation = compensationComponent(job, profile);
  const language = languageComponent(job, profile);
  const workAuth = workAuthComponent(job, profile);

  const blockers = [compensation.blocker, workAuth.blocker].filter(Boolean) as string[];
  const components = [
    { key: 'hard_requirements' as const, result: hard },
    { key: 'skill_overlap' as const, result: skills },
    { key: 'title_relevance' as const, result: title },
    { key: 'seniority_fit' as const, result: seniority },
    { key: 'industry_fit' as const, result: industry },
    { key: 'location_fit' as const, result: location },
    { key: 'compensation_fit' as const, result: compensation },
    { key: 'language_fit' as const, result: language },
    { key: 'work_auth_fit' as const, result: workAuth },
  ];

  const scores = Object.fromEntries(components.map(({ key, result }) => [key, result.score])) as Record<ScoreComponentKey, number>;
  const reasons = components
    .filter(({ result }) => result.score >= 70)
    .sort((a, b) => b.result.score - a.result.score)
    .slice(0, 4)
    .map(({ result }) => result.explanation);
  const gaps = components
    .filter(({ result }) => result.score <= 45)
    .sort((a, b) => a.result.score - b.result.score)
    .slice(0, 4)
    .map(({ result }) => result.explanation);

  return buildExplanationFromScores(scores, {
    method: 'rules',
    componentReasons: Object.fromEntries(components.map(({ key, result }) => [key, result.explanation])),
    componentEvidence: Object.fromEntries(components.map(({ key, result }) => [key, result.evidence || []])),
    reasons,
    gaps,
    blockers,
  });
}

/** Map a MatchExplanation onto the job_matches score columns. */
export function scoresFromExplanation(explanation: MatchExplanation): Record<ScoreComponentKey, number> {
  return Object.fromEntries(
    explanation.components.map((component) => [component.key, component.score]),
  ) as Record<ScoreComponentKey, number>;
}
