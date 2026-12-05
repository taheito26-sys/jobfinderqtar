import { describe, expect, it } from 'vitest';

import {
  buildSearchQueryPlan,
  cleanSearchQuery,
  correctRoleTypos,
  expandBoardKeywords,
  expandRelatedTitles,
  expandRoleAbbreviations,
} from '../../supabase/functions/_shared/search-query.ts';
import {
  computeSearchRank,
  isLikelyListingJob,
  rankSearchJobs,
} from '../../supabase/functions/_shared/search-ranking.ts';
import { buildLinkedInSearchVariants } from '../../supabase/functions/_shared/linkedin-profile-search.ts';
import {
  editDistance,
  parseSearchQuery,
  scoreJobSearchRelevance,
} from '../lib/search-relevance';

describe('search query understanding', () => {
  it('strips location suffixes and board noise', () => {
    expect(cleanSearchQuery('personal trainer jobs in Qatar')).toBe('personal trainer');
    expect(cleanSearchQuery('software engineer in Doha')).toBe('software engineer');
    expect(cleanSearchQuery('project manager vacancies')).toBe('project manager');
    expect(cleanSearchQuery('jobs in Qatar')).toBe('');
  });

  it('expands a fitness role into related titles', () => {
    const related = expandRelatedTitles('personal trainer');
    expect(related).toContain('fitness instructor');
    expect(related).toContain('fitness coach');
    expect(expandRelatedTitles('مدرب شخصي')).toContain('fitness instructor');
  });

  it('does not widen a company-qualified query', () => {
    expect(expandRelatedTitles('QNB sales')).toEqual([]);
    const plan = buildSearchQueryPlan('QNB sales', { limit: 6 });
    expect(plan.core).toBe('QNB sales');
    expect(plan.variants).toEqual(['QNB sales']);
  });

  it('turns a generic browse query into a location search', () => {
    const plan = buildSearchQueryPlan('jobs in Qatar', { location: 'Qatar', limit: 6 });
    expect(plan.core).toBe('Qatar');
    expect(plan.cleaned).toBe(true);
    expect(buildSearchQueryPlan('jobs in Doha', { location: 'Qatar' }).core).toBe('Doha');
  });

  it('corrects a one-letter typo in a known job title', () => {
    expect(correctRoleTypos('accountent')).toBe('accountant');
    expect(correctRoleTypos('nures')).toBe('nurse');
    expect(correctRoleTypos('QNB sales')).toBe('QNB sales');
    const plan = buildSearchQueryPlan('accountent', { limit: 6 });
    expect(plan.core).toBe('accountant');
    expect(plan.related).toContain('financial accountant');
  });

  it('keeps the cleaned query first and caps the variant list', () => {
    const plan = buildSearchQueryPlan('personal trainer jobs in Qatar', { limit: 6 });
    expect(plan.core).toBe('personal trainer');
    expect(plan.cleaned).toBe(true);
    expect(plan.variants[0]).toBe('personal trainer');
    expect(plan.variants).toContain('fitness instructor');
    expect(plan.variants.length).toBeLessThanOrEqual(6);
  });

  it('adds profile titles only when they are close to the query', () => {
    const plan = buildSearchQueryPlan('personal trainer', {
      profileTitles: ['Senior Personal Trainer', 'Sales Manager'],
      limit: 10,
    });
    expect(plan.variants).toContain('Senior Personal Trainer');
    expect(plan.variants).not.toContain('Sales Manager');
  });

  it('translates an Arabic query while keeping the original first', () => {
    const plan = buildSearchQueryPlan('مهندس مدني', { limit: 6 });
    expect(plan.core).toBe('مهندس مدني');
    expect(plan.variants).toContain('مهندس مدني');
    expect(plan.variants).toContain('civil engineer');
  });

  it('expands the HR acronym into human-resources variants', () => {
    expect(buildSearchQueryPlan('HR', { limit: 3 }).variants).toContain('human resources');
    expect(buildSearchQueryPlan('HR Manager', { limit: 3 }).variants).toContain('human resources manager');
  });

  it('expands LinkedIn seeds with related titles', () => {
    const variants = buildLinkedInSearchVariants({ keywords: 'personal trainer' });
    expect(variants).toContain('personal trainer');
    expect(variants).toContain('fitness instructor');
  });

  it('adds board-friendly abbreviations to the query plan', () => {
    expect(expandRoleAbbreviations('administrative assistant')).toEqual(['admin assistant']);
    expect(expandRoleAbbreviations('accounts assistant')).toEqual(['accounting assistant']);
    expect(buildSearchQueryPlan('Administrative Assistant', { limit: 6 }).variants)
      .toContain('admin assistant');
  });

  it('broadens board discovery without loosening final relevance', () => {
    const boardKeywords = expandBoardKeywords('Administrative Assistant');
    expect(boardKeywords).toContain('admin assistant');
    expect(boardKeywords).toContain('office');
    expect(boardKeywords).toContain('assistant');

    const relevanceVariants = buildSearchQueryPlan('Administrative Assistant', { limit: 6 }).variants;
    expect(relevanceVariants).not.toContain('assistant');
    expect(scoreJobSearchRelevance({ title: 'Dental Assistant' }, 'administrative assistant').matched).toBe(false);
  });
});

describe('search quality ranking', () => {
  it('detects listing pages and listing-style titles', () => {
    expect(isLikelyListingJob({ apply_url: 'https://www.linkedin.com/jobs/search?keywords=personal%20trainer' })).toBe(true);
    expect(isLikelyListingJob({ title: '250 Personal Trainer jobs in Qatar' })).toBe(true);
    expect(isLikelyListingJob({
      title: 'Personal Trainer',
      company: 'Fitness First',
      apply_url: 'https://www.linkedin.com/jobs/view/1234567890',
    })).toBe(false);
  });

  it('rewards freshness and salary transparency', () => {
    const fresh = computeSearchRank({ relevance_score: 70, posted_age_days: 3, salary_min: 6000 });
    const old = computeSearchRank({ relevance_score: 70, posted_age_days: 90, stale: true });
    expect(fresh).toBeGreaterThan(old);
  });

  it('prefers query relevance over profile relevance', () => {
    const queryMatch = computeSearchRank({ query_relevance_score: 90, relevance_score: 10 });
    const profileOnly = computeSearchRank({ query_relevance_score: 20, relevance_score: 100 });
    expect(queryMatch).toBeGreaterThan(profileOnly);
  });

  it('filters listings and sorts best-first', () => {
    const ranked = rankSearchJobs([
      { title: 'Personal Trainer', relevance_score: 60, posted_age_days: 45 },
      { title: 'Personal Trainer jobs in Qatar', apply_url: 'https://www.linkedin.com/jobs/search?keywords=trainer' },
      { title: 'Fitness Instructor', relevance_score: 80, posted_age_days: 2 },
    ]);
    expect(ranked).toHaveLength(2);
    expect(ranked[0].title).toBe('Fitness Instructor');
    expect(ranked[0].search_rank).toBeGreaterThan(ranked[1].search_rank);
  });
});

describe('in-feed search relevance', () => {
  it('parses quoted phrases and exclusions', () => {
    expect(parseSearchQuery('"project manager" -sales')).toEqual({
      tokens: [],
      phrases: ['project manager'],
      excluded: ['sales'],
    });
  });

  it('ranks a title hit above a description-only hit', () => {
    const titleHit = scoreJobSearchRelevance({ title: 'Senior Accountant' }, 'accountant');
    const descriptionHit = scoreJobSearchRelevance(
      { title: 'Office Assistant', description: 'Support the accountant with invoices.' },
      'accountant',
    );
    expect(titleHit.matched).toBe(true);
    expect(descriptionHit.matched).toBe(true);
    expect(titleHit.score).toBeGreaterThan(descriptionHit.score);
  });

  it('tolerates a small typo', () => {
    const typo = scoreJobSearchRelevance({ title: 'Accountant' }, 'accountent');
    expect(typo.matched).toBe(true);
    expect(typo.fuzzy).toBe(true);
    expect(editDistance('accountent', 'accountant', 2)).toBe(1);
  });

  it('honours exclusions', () => {
    const excluded = scoreJobSearchRelevance(
      { title: 'Sales Manager', description: 'Accounting and sales leadership.' },
      'accountant -sales',
    );
    expect(excluded.matched).toBe(false);
  });

  it('requires quoted phrases', () => {
    const phraseHit = scoreJobSearchRelevance({ title: 'Senior Project Manager' }, '"project manager"');
    const phraseMiss = scoreJobSearchRelevance({ title: 'Project Coordinator' }, '"project manager"');
    expect(phraseHit.matched).toBe(true);
    expect(phraseHit.titleMatch).toBe(true);
    expect(phraseMiss.matched).toBe(false);
  });

  it('matches an Arabic query against an English title', () => {
    const result = scoreJobSearchRelevance({ title: 'Civil Engineer' }, 'مهندس مدني');
    expect(result.matched).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(80);
  });

  it('does not let a company name satisfy a role word', () => {
    const falsePositive = scoreJobSearchRelevance(
      { title: 'Senior Project Specialist', company: 'Candidzone HR Solutions', location: 'Doha, Qatar' },
      'HR Manager',
    );
    expect(falsePositive.matched).toBe(false);
  });

  it('still accepts a company qualifier like QNB', () => {
    const qnb = scoreJobSearchRelevance(
      { title: 'Sales Manager', company: 'QNB Group', location: 'Doha, Qatar' },
      'QNB sales',
    );
    expect(qnb.matched).toBe(true);
  });

  it('still matches a real HR title at an HR-named company', () => {
    const hr = scoreJobSearchRelevance(
      { title: 'HR Specialist', company: 'Candidzone HR Solutions' },
      'HR',
    );
    expect(hr.matched).toBe(true);
  });

  it('still matches location-only queries', () => {
    const doha = scoreJobSearchRelevance(
      { title: 'Project Manager', company: 'Al Baddad International', location: 'Doha, Qatar' },
      'Doha',
    );
    expect(doha.matched).toBe(true);
  });

  it('rejects an unrelated role and treats an empty query as match-all', () => {
    expect(scoreJobSearchRelevance({ title: 'Pastry Chef' }, 'civil engineer').matched).toBe(false);
    expect(scoreJobSearchRelevance({ title: 'Pastry Chef' }, '   ')).toMatchObject({ matched: true, score: 0 });
  });
});
