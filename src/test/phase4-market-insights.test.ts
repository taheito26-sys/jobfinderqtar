import { describe, expect, it } from 'vitest';
import { buildMarketInsights, QAR_MINIMUM_WAGE } from '@/lib/market-insights';

const NOW = new Date('2026-11-30T12:00:00.000Z');

function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

describe('Phase 4 — Qatar market insights', () => {
  it('returns a zeroed snapshot for an empty feed', () => {
    const insights = buildMarketInsights([], [], NOW);
    expect(insights.totalJobs).toBe(0);
    expect(insights.salaryCoveragePct).toBe(0);
    expect(insights.medianMonthlyQar).toBeNull();
    expect(insights.postingTrend).toHaveLength(8);
  });

  it('aggregates salaries, titles, sources, locations and eligibility flags', () => {
    const jobs = [
      {
        id: '1', title: 'مهندس مدني', company: 'Qatar Construction', location: 'الدوحة',
        remote_type: 'onsite', seniority_level: 'senior', salary_min: 9000, salary_max: 12000,
        salary_currency: 'QAR', posted_at: daysAgo(2), source_id: 'src-1', status: 'new',
        description: 'مطلوب مهندس مدني خبرة 5 سنوات',
        raw_data: { flags: { eligibility: [{ code: 'qatari_nationals_only', label: 'Qatari nationals only' }] } },
      },
      {
        id: '2', title: 'Senior Accountant', company: 'Doha Finance', location: 'Doha, Qatar',
        remote_type: 'hybrid', seniority_level: 'senior', salary_min: 7000, salary_max: 9000,
        salary_currency: 'QAR', posted_at: daysAgo(10), source_id: 'src-2', status: 'new',
        description: 'Senior accountant with Arabic and English.',
      },
      {
        id: '3', title: 'Driver', company: 'Doha Finance', location: 'Al Wakrah',
        remote_type: 'onsite', seniority_level: '', salary_min: 1200, salary_max: 1500,
        salary_currency: 'QAR', posted_at: daysAgo(40), source_id: 'src-2', status: 'archived',
        description: 'Driver required.',
      },
      {
        id: '4', title: 'Civil Engineer', company: 'Qatar Construction', location: 'Lusail',
        remote_type: 'remote', seniority_level: 'mid', salary_min: null, salary_max: null,
        salary_currency: null, posted_at: daysAgo(4), source_id: 'src-1', status: 'new',
        description: 'Civil engineer for a remote planning role.',
      },
    ];
    const sources = [
      { id: 'src-1', source_name: 'Qatar Living' },
      { id: 'src-2', source_name: 'LinkedIn' },
    ];

    const insights = buildMarketInsights(jobs, sources, NOW);

    expect(insights.totalJobs).toBe(4);
    expect(insights.activeJobs).toBe(3);
    expect(insights.newLast7Days).toBe(2);
    expect(insights.newLast30Days).toBe(3);
    expect(insights.salaryListed).toBe(3);
    expect(insights.salaryCoveragePct).toBe(75);
    // Midpoints: 10,500 / 8,000 / 1,350 -> median 8,000
    expect(insights.medianMonthlyQar).toBe(8000);
    expect(insights.belowMinimumWage).toBe(1);
    expect(insights.arabicPostings).toBe(1);
    expect(insights.arabicSharePct).toBe(25);

    // The Arabic title is translated before grouping, so it joins "Civil Engineer".
    expect(insights.topTitles[0]).toEqual({ name: 'Civil Engineer', count: 2 });
    expect(insights.topCompanies).toEqual(expect.arrayContaining([
      { name: 'Qatar Construction', count: 2 },
      { name: 'Doha Finance', count: 2 },
    ]));
    expect(insights.topLocations.map((location) => location.name)).toEqual(
      expect.arrayContaining(['Doha', 'Al Wakrah', 'Lusail']),
    );
    expect(insights.sourceMix).toEqual(expect.arrayContaining([
      { name: 'Qatar Living', count: 2 },
      { name: 'LinkedIn', count: 2 },
    ]));
    expect(insights.eligibility).toEqual([
      { code: 'qatari_nationals_only', label: 'Qatari nationals only', count: 1 },
    ]);

    const firstBand = insights.salaryBands[0];
    expect(firstBand.label).toContain(QAR_MINIMUM_WAGE.toLocaleString());
    expect(firstBand.count).toBe(1);
    expect(insights.postingTrend.reduce((sum, point) => sum + point.count, 0)).toBe(4);
    expect(insights.remoteMix).toEqual(expect.arrayContaining([
      { name: 'On-site', count: 2 },
      { name: 'Hybrid', count: 1 },
      { name: 'Remote', count: 1 },
    ]));
  });

  it('ignores non-QAR salaries instead of treating them as QAR', () => {
    const insights = buildMarketInsights([
      {
        id: '1', title: 'Engineer', company: 'X', location: 'Doha',
        salary_min: 5000, salary_max: 6000, salary_currency: 'USD',
        posted_at: daysAgo(1), status: 'new',
      },
    ], [], NOW);
    expect(insights.salaryListed).toBe(0);
    expect(insights.medianMonthlyQar).toBeNull();
  });
});
