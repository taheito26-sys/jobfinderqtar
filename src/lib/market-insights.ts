/**
 * Aggregate the user's saved Qatar jobs into market insights.
 *
 * The numbers are a snapshot of the user's own feed, not a census of the whole
 * Qatari market — the page labels them that way. Everything is computed
 * client-side from jobs already loaded by the feed, so there are no extra
 * queries or edge functions.
 */
import { hasArabic, translateArabicTerms } from '../../supabase/functions/_shared/job-synonyms';

export const QAR_MINIMUM_WAGE = 1800;

export interface MarketJob {
  id?: string;
  title?: string | null;
  company?: string | null;
  location?: string | null;
  remote_type?: string | null;
  seniority_level?: string | null;
  employment_type?: string | null;
  salary_min?: number | null;
  salary_max?: number | null;
  salary_currency?: string | null;
  posted_at?: string | null;
  created_at?: string | null;
  source_id?: string | null;
  status?: string | null;
  description?: string | null;
  raw_data?: any;
}

export interface MarketSource {
  id: string;
  source_name?: string | null;
  source_type?: string | null;
}

export interface MarketCount {
  name: string;
  count: number;
}

export interface SalaryBand {
  label: string;
  count: number;
}

export interface PostingTrendPoint {
  week: string;
  label: string;
  count: number;
}

export interface EligibilityInsight {
  code: string;
  label: string;
  count: number;
}

export interface MarketInsights {
  totalJobs: number;
  activeJobs: number;
  newLast7Days: number;
  newLast30Days: number;
  salaryListed: number;
  salaryCoveragePct: number;
  medianMonthlyQar: number | null;
  belowMinimumWage: number;
  arabicPostings: number;
  arabicSharePct: number;
  remoteMix: MarketCount[];
  topTitles: MarketCount[];
  topCompanies: MarketCount[];
  topLocations: MarketCount[];
  sourceMix: MarketCount[];
  seniorityMix: MarketCount[];
  salaryBands: SalaryBand[];
  postingTrend: PostingTrendPoint[];
  eligibility: EligibilityInsight[];
}

const GENERIC_COMPANIES = new Set([
  '', 'unknown', 'n/a', 'na', 'confidential', 'private', 'company',
  'indeed', 'linkedin', 'bayt', 'gulftalent', 'naukrigulf', 'tanqeeb', 'qatar living',
]);

function titleCase(value: string): string {
  return value
    .toLowerCase()
    .split(' ')
    .map((word) => word ? word[0].toUpperCase() + word.slice(1) : word)
    .join(' ');
}

function cleanTitle(value: string | null | undefined): string | null {
  const raw = String(value || '').trim();
  if (!raw) return null;
  // Drop listing-page noise so "50+ Civil Engineer Jobs, Employment" becomes
  // "Civil Engineer" rather than dominating the top-titles chart.
  let title = raw
    .replace(/^\d[\d,+]*\s+/i, '')
    .replace(/\s*[|–—-]\s*(jobs?|vacancies|employment).*$/i, '')
    .replace(/,?\s*(jobs?|vacancies|employment)\b.*$/i, '')
    .replace(/\s*\(.*?\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!title) title = raw;
  const translated = hasArabic(title) ? translateArabicTerms(title).trim() : title;
  return titleCase(translated || title);
}

function cleanCompany(value: string | null | undefined): string | null {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (GENERIC_COMPANIES.has(raw.toLowerCase())) return null;
  if (/^\d[\d,]*\s+jobs?$/i.test(raw)) return null;
  return raw;
}

function cleanLocation(value: string | null | undefined): string | null {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const translated = hasArabic(raw) ? translateArabicTerms(raw) : raw;
  const first = translated.split(',')[0].trim();
  if (!first) return null;
  const lower = first.toLowerCase();
  if (['qatar', 'doha', 'al wakrah', 'al khor', 'lusail', 'mesaieed', 'dukhan', 'al rayyan', 'al shamal', 'umm salal', 'al daayen'].includes(lower)) {
    return titleCase(lower === 'al wakrah' ? 'Al Wakrah' : lower === 'al khor' ? 'Al Khor' : lower === 'al rayyan' ? 'Al Rayyan' : lower === 'al shamal' ? 'Al Shamal' : lower === 'umm salal' ? 'Umm Salal' : lower === 'al daayen' ? 'Al Daayen' : lower);
  }
  if (lower.includes('doha')) return 'Doha';
  return titleCase(first);
}

function topCounts(map: Map<string, number>, limit: number): MarketCount[] {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

function increment(map: Map<string, number>, key: string | null, amount = 1) {
  if (!key) return;
  map.set(key, (map.get(key) || 0) + amount);
}

function salaryMidpoint(job: MarketJob): number | null {
  const currency = String(job.salary_currency || 'QAR').toUpperCase();
  if (currency !== 'QAR') return null;
  const min = typeof job.salary_min === 'number' ? job.salary_min : null;
  const max = typeof job.salary_max === 'number' ? job.salary_max : null;
  if (min === null && max === null) return null;
  if (min !== null && max !== null) return (min + max) / 2;
  return (min ?? max) as number;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[middle - 1] + sorted[middle]) / 2)
    : Math.round(sorted[middle]);
}

function startOfWeek(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  const day = copy.getDay(); // 0 Sunday
  copy.setDate(copy.getDate() - day);
  return copy;
}

function weekKey(date: Date): string {
  return startOfWeek(date).toISOString().slice(0, 10);
}

function postingDate(job: MarketJob): Date | null {
  const raw = job.posted_at || job.created_at;
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function buildMarketInsights(
  jobs: MarketJob[],
  sources: MarketSource[] = [],
  now: Date = new Date(),
): MarketInsights {
  const sourceNames = new Map(sources.map((source) => [source.id, source.source_name || source.source_type || 'Other']));
  const titleCounts = new Map<string, number>();
  const companyCounts = new Map<string, number>();
  const locationCounts = new Map<string, number>();
  const sourceCounts = new Map<string, number>();
  const seniorityCounts = new Map<string, number>();
  const remoteCounts = new Map<string, number>([
    ['On-site', 0], ['Remote', 0], ['Hybrid', 0], ['Not specified', 0],
  ]);
  const eligibilityCounts = new Map<string, { label: string; count: number }>();

  const bands: SalaryBand[] = [
    { label: `Below QAR ${QAR_MINIMUM_WAGE.toLocaleString()}`, count: 0 },
    { label: '1,800–2,999', count: 0 },
    { label: '3,000–4,999', count: 0 },
    { label: '5,000–7,999', count: 0 },
    { label: '8,000–11,999', count: 0 },
    { label: '12,000+', count: 0 },
  ];

  const trendWeeks: Date[] = [];
  for (let index = 7; index >= 0; index -= 1) {
    const week = startOfWeek(now);
    week.setDate(week.getDate() - index * 7);
    trendWeeks.push(week);
  }
  const trendCounts = new Map<string, number>(trendWeeks.map((week) => [week.toISOString().slice(0, 10), 0]));

  let activeJobs = 0;
  let newLast7Days = 0;
  let newLast30Days = 0;
  let salaryListed = 0;
  let belowMinimumWage = 0;
  let arabicPostings = 0;
  const salaries: number[] = [];

  for (const job of jobs) {
    if (job.status !== 'archived') activeJobs += 1;

    const posted = postingDate(job);
    if (posted) {
      const ageDays = (now.getTime() - posted.getTime()) / (24 * 60 * 60 * 1000);
      if (ageDays <= 7) newLast7Days += 1;
      if (ageDays <= 30) newLast30Days += 1;
      const key = weekKey(posted);
      if (trendCounts.has(key)) trendCounts.set(key, (trendCounts.get(key) || 0) + 1);
    }

    increment(titleCounts, cleanTitle(job.title));
    increment(companyCounts, cleanCompany(job.company));
    increment(locationCounts, cleanLocation(job.location));

    const sourceName = job.source_id ? sourceNames.get(job.source_id) || 'Other' : 'Direct / manual';
    increment(sourceCounts, sourceName);

    const seniority = String(job.seniority_level || '').trim();
    increment(seniorityCounts, seniority ? titleCase(seniority) : 'Not specified');

    const remote = String(job.remote_type || '').toLowerCase();
    const remoteLabel = remote === 'remote' ? 'Remote' : remote === 'hybrid' ? 'Hybrid' : remote === 'onsite' ? 'On-site' : 'Not specified';
    remoteCounts.set(remoteLabel, (remoteCounts.get(remoteLabel) || 0) + 1);

    const midpoint = salaryMidpoint(job);
    if (midpoint !== null) {
      salaryListed += 1;
      salaries.push(midpoint);
      const max = typeof job.salary_max === 'number' ? job.salary_max : midpoint;
      if (max < QAR_MINIMUM_WAGE) belowMinimumWage += 1;
      const bandIndex = max < QAR_MINIMUM_WAGE ? 0
        : max < 3000 ? 1
          : max < 5000 ? 2
            : max < 8000 ? 3
              : max < 12000 ? 4 : 5;
      bands[bandIndex].count += 1;
    }

    if (hasArabic(`${job.title || ''} ${job.description || ''}`)) arabicPostings += 1;

    const eligibility = job.raw_data?.flags?.eligibility;
    if (Array.isArray(eligibility)) {
      for (const flag of eligibility) {
        const code = String(flag?.code || '').trim();
        if (!code) continue;
        const existing = eligibilityCounts.get(code);
        eligibilityCounts.set(code, {
          label: String(flag?.label || code),
          count: (existing?.count || 0) + 1,
        });
      }
    }
  }

  const totalJobs = jobs.length;
  return {
    totalJobs,
    activeJobs,
    newLast7Days,
    newLast30Days,
    salaryListed,
    salaryCoveragePct: totalJobs > 0 ? Math.round((salaryListed / totalJobs) * 100) : 0,
    medianMonthlyQar: median(salaries),
    belowMinimumWage,
    arabicPostings,
    arabicSharePct: totalJobs > 0 ? Math.round((arabicPostings / totalJobs) * 100) : 0,
    remoteMix: [...remoteCounts.entries()].map(([name, count]) => ({ name, count })),
    topTitles: topCounts(titleCounts, 10),
    topCompanies: topCounts(companyCounts, 8),
    topLocations: topCounts(locationCounts, 8),
    sourceMix: topCounts(sourceCounts, 8),
    seniorityMix: topCounts(seniorityCounts, 6),
    salaryBands: bands,
    postingTrend: trendWeeks.map((week) => {
      const key = week.toISOString().slice(0, 10);
      return {
        week: key,
        label: week.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
        count: trendCounts.get(key) || 0,
      };
    }),
    eligibility: [...eligibilityCounts.entries()]
      .map(([code, value]) => ({ code, label: value.label, count: value.count }))
      .sort((a, b) => b.count - a.count),
  };
}
