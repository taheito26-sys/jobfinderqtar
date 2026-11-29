import { describe, expect, it } from 'vitest';
import {
  areLikelyDuplicates,
  canonicalJobUrl,
  dedupeByFingerprint,
  jobFingerprint,
  normalizeCityForFingerprint,
  normalizeCompanyForFingerprint,
  normalizeTitleForFingerprint,
} from '../../supabase/functions/_shared/job-fingerprint';
import {
  QAR_MINIMUM_WAGE,
  formatSalaryRange,
  normalizeSalary,
  parseSalaryText,
} from '../../supabase/functions/_shared/salary-normalizer';
import {
  formatPostedAge,
  normalizeJobDates,
  parseFlexibleJobDate,
} from '../../supabase/functions/_shared/date-normalizer';

const NOW = new Date('2026-11-30T10:00:00Z');

describe('job fingerprint', () => {
  it('strips title noise and parentheticals', () => {
    expect(normalizeTitleForFingerprint('URGENT: Accountant (Doha) - Hiring Now')).toBe('accountant');
    expect(normalizeTitleForFingerprint('Senior Accountant M/F')).toBe('senior accountant');
    expect(normalizeTitleForFingerprint('Full Stack Developer')).toBe('full stack developer');
  });

  it('strips company legal suffixes', () => {
    expect(normalizeCompanyForFingerprint('Acme Trading W.L.L.')).toBe('acme');
    expect(normalizeCompanyForFingerprint('Acme LLC')).toBe('acme');
    expect(normalizeCompanyForFingerprint('Qatar Living')).toBe('living');
  });

  it('folds Doha-area city aliases', () => {
    expect(normalizeCityForFingerprint('Doha, Qatar')).toBe('doha');
    expect(normalizeCityForFingerprint('Doha Metropolitan Area')).toBe('doha');
    expect(normalizeCityForFingerprint('Al Wakrah, Qatar')).toBe('wakrah');
    expect(normalizeCityForFingerprint('Qatar')).toBe('');
  });

  it('matches the same vacancy across sources', () => {
    const linkedin = {
      title: 'Accountant',
      company: 'Acme Trading W.L.L.',
      location: 'Doha, Qatar',
      apply_url: 'https://www.linkedin.com/jobs/view/123?trk=public_jobs',
    };
    const gulftalent = {
      title: 'URGENT: Accountant (Doha)',
      company: 'Acme LLC',
      location: 'Doha Metropolitan Area',
      apply_url: 'https://www.gulftalent.com/jobs/at/accountant-1234',
    };
    expect(jobFingerprint(linkedin).key).toBe(jobFingerprint(gulftalent).key);
    expect(areLikelyDuplicates(linkedin, gulftalent)).toBe(true);
  });

  it('keeps genuinely different locations apart', () => {
    const doha = { title: 'Chef', company: 'Rixos', location: 'Doha, Qatar' };
    const lusail = { title: 'Chef', company: 'Rixos', location: 'Lusail, Qatar' };
    expect(areLikelyDuplicates(doha, lusail)).toBe(false);
  });

  it('canonicalises URLs by dropping tracking params and trailing slashes', () => {
    expect(canonicalJobUrl('https://www.Example.com/jobs/123/?utm_source=x&jk=1#top')).toBe('https://example.com/jobs/123');
  });

  it('dedupes lists by URL and fingerprint', () => {
    const jobs = [
      { title: 'Accountant', company: 'Acme LLC', location: 'Doha', apply_url: 'https://a.com/1' },
      { title: 'Accountant (Urgent)', company: 'Acme W.L.L.', location: 'Doha, Qatar', apply_url: 'https://b.com/2' },
      { title: 'Driver', company: 'Acme LLC', location: 'Doha', apply_url: 'https://a.com/3' },
    ];
    expect(dedupeByFingerprint(jobs)).toHaveLength(2);
  });
});

describe('salary normalization', () => {
  it('parses a QAR range', () => {
    const salary = parseSalaryText('Salary: QAR 8,000 - 10,000 per month');
    expect(salary).toMatchObject({ min: 8000, max: 10000, currency: 'QAR', period: 'month' });
    expect(salary?.below_minimum).toBe(false);
  });

  it('parses k-suffixed ranges', () => {
    const salary = parseSalaryText('8k-10k QAR monthly');
    expect(salary).toMatchObject({ min: 8000, max: 10000 });
  });

  it('converts USD to monthly QAR', () => {
    const salary = parseSalaryText('Salary USD 2,500 per month');
    expect(salary?.currency).toBe('QAR');
    expect(salary?.min).toBe(Math.round(2500 * 3.64));
  });

  it('annualizes correctly', () => {
    const salary = parseSalaryText('QAR 96,000 per annum');
    expect(salary?.min).toBe(8000);
  });

  it('sums package components', () => {
    const salary = parseSalaryText('Package: basic 4,000 + housing 1,500 + transport 500 QAR');
    expect(salary).toMatchObject({ min: 6000, max: 6000, package_type: 'package' });
  });

  it('flags pay below the QAR 1,800 minimum wage', () => {
    const salary = parseSalaryText('Salary: QAR 1,500 per month');
    expect(salary?.below_minimum).toBe(true);
    expect(QAR_MINIMUM_WAGE).toBe(1800);
  });

  it('uses structured fields over description text', () => {
    const salary = normalizeSalary({
      salary_min: 7000,
      salary_max: 9000,
      salary_currency: 'QAR',
      description: 'Salary negotiable',
    });
    expect(salary).toMatchObject({ min: 7000, max: 9000 });
  });

  it('falls back to the description when fields are empty', () => {
    const salary = normalizeSalary({
      description: 'We offer a package of QAR 12,000 per month plus visa.',
    });
    expect(salary?.min).toBe(12000);
    expect(salary?.package_type).toBe('package');
  });

  it('formats a range for display', () => {
    expect(formatSalaryRange({ min: 8000, max: 10000 })).toBe('QAR 8,000 – 10,000 / month');
    expect(formatSalaryRange({ min: 6000, max: 6000 })).toBe('QAR 6,000 / month');
  });
});

describe('date normalization', () => {
  it('parses relative dates', () => {
    expect(parseFlexibleJobDate('3 days ago', NOW)?.toISOString()).toBe('2026-11-27T10:00:00.000Z');
    expect(parseFlexibleJobDate('an hour ago', NOW)?.toISOString()).toBe('2026-11-30T09:00:00.000Z');
    expect(parseFlexibleJobDate('a month ago', NOW)?.toISOString()).toBe('2026-10-31T10:00:00.000Z');
    expect(parseFlexibleJobDate('30+ days ago', NOW)?.toISOString()).toBe('2026-10-31T10:00:00.000Z');
  });

  it('parses prefixed relative dates', () => {
    expect(parseFlexibleJobDate('Posted 2 weeks ago', NOW)?.toISOString()).toBe('2026-11-16T10:00:00.000Z');
  });

  it('parses dd/mm/yyyy and named months', () => {
    expect(parseFlexibleJobDate('29/11/2026', NOW)?.toISOString()).toBe('2026-11-29T00:00:00.000Z');
    expect(parseFlexibleJobDate('29 Nov 2026', NOW)?.toISOString()).toBe('2026-11-29T00:00:00.000Z');
    expect(parseFlexibleJobDate('Nov 29, 2026', NOW)?.toISOString()).toBe('2026-11-29T00:00:00.000Z');
  });

  it('keeps ISO timestamps intact', () => {
    expect(parseFlexibleJobDate('2026-11-29T08:00:00Z', NOW)?.toISOString()).toBe('2026-11-29T08:00:00.000Z');
  });

  it('rejects future dates beyond clock skew', () => {
    expect(parseFlexibleJobDate('2027-01-01', NOW)).toBeNull();
  });

  it('normalizes job date fields with age and staleness', () => {
    const fresh = normalizeJobDates({ source_created_at: '2 days ago' }, NOW);
    expect(fresh).toMatchObject({ posted_at: '2026-11-28T10:00:00.000Z', age_days: 2, stale: false });
    const stale = normalizeJobDates({ posted_at: '2026-09-01' }, NOW);
    expect(stale.stale).toBe(true);
  });

  it('formats a friendly age label', () => {
    expect(formatPostedAge('2026-11-30T08:00:00Z', NOW)).toBe('Today');
    expect(formatPostedAge('2026-11-27T10:00:00Z', NOW)).toBe('3 days ago');
    expect(formatPostedAge('2026-11-16T10:00:00Z', NOW)).toBe('2 weeks ago');
  });
});
