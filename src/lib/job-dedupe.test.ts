import { describe, expect, it } from 'vitest';
import { isDuplicateJob, locationsMatch, normalizeLocationKey } from './job-dedupe';

const base = { title: 'Fitness Instructor', company: 'Rixos Hotels', location: 'Lusail, Qatar' };

describe('normalizeLocationKey', () => {
  it('keeps only the first segment, lowercased', () => {
    expect(normalizeLocationKey('Doha, Doha, Qatar')).toBe('doha');
    expect(normalizeLocationKey('  Doha Metropolitan Area ')).toBe('doha metropolitan area');
    expect(normalizeLocationKey(null)).toBe('');
  });
});

describe('locationsMatch', () => {
  it('matches identical cities', () => {
    expect(locationsMatch('Doha, Qatar', 'Doha, Doha, Qatar')).toBe(true);
  });

  it('matches city vs metropolitan area', () => {
    expect(locationsMatch('Doha, Qatar', 'Doha Metropolitan Area')).toBe(true);
  });

  it('treats different cities as distinct', () => {
    expect(locationsMatch('Lusail, Qatar', 'Doha Metropolitan Area')).toBe(false);
  });

  it('is conservative when a location is missing', () => {
    expect(locationsMatch('', 'Doha, Qatar')).toBe(true);
  });
});

describe('isDuplicateJob', () => {
  const existing = [{ apply_url: 'https://linkedin.com/jobs/view/1', ...base }];

  it('matches on apply URL', () => {
    expect(isDuplicateJob({ ...base, apply_url: 'https://linkedin.com/jobs/view/1' }, existing)).toBe(true);
  });

  it('matches on title, company and compatible location', () => {
    expect(isDuplicateJob({ title: 'fitness instructor', company: 'rixos hotels', location: 'Lusail, Qatar' }, existing)).toBe(true);
  });

  it('does not treat the same role at a different venue as a duplicate', () => {
    expect(
      isDuplicateJob(
        { title: 'Fitness Instructor', company: 'Rixos Hotels', location: 'Doha Metropolitan Area' },
        existing,
      ),
    ).toBe(false);
  });

  it('matches the same role when only the location formatting differs', () => {
    expect(
      isDuplicateJob(
        { title: 'Fitness Instructor', company: 'Rixos Hotels', location: 'Doha, Qatar' },
        [{ title: 'Fitness Instructor', company: 'Rixos Hotels', location: 'Doha Metropolitan Area' }],
      ),
    ).toBe(true);
  });

  it('ignores entries without a title or company', () => {
    expect(isDuplicateJob({ apply_url: 'https://example.com/2' }, existing)).toBe(false);
  });
});
