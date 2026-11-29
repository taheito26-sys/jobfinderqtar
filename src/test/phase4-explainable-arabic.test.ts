import { describe, expect, it } from 'vitest';
import {
  hasArabic,
  matchesJobSearch,
  normalizeArabic,
  normalizeMultilingualText,
  queryVariants,
  textMatchesQuery,
  titlesRelated,
  translateArabicTerms,
} from '../../supabase/functions/_shared/job-synonyms';
import {
  MATCH_WEIGHTS,
  buildExplanationFromScores,
  explainMatchWithRules,
  scoresFromExplanation,
} from '../../supabase/functions/_shared/match-explanations';

describe('Phase 4 — Arabic/English job synonyms', () => {
  it('normalizes Arabic orthography (alef forms, ta marbuta, diacritics)', () => {
    expect(normalizeArabic('أحمد')).toBe(normalizeArabic('احمد'));
    expect(normalizeArabic('محاسبة')).toBe(normalizeArabic('محاسبه'));
    expect(normalizeArabic('مُحَاسِب')).toBe(normalizeArabic('محاسب'));
    expect(normalizeArabic('٢٠٢٦')).toBe('2026');
  });

  it('translates common Qatar job titles to English', () => {
    expect(translateArabicTerms('محاسب أول')).toBe('senior accountant');
    expect(translateArabicTerms('مهندس مدني')).toBe('civil engineer');
    expect(translateArabicTerms('مندوب مبيعات')).toBe('sales representative');
    expect(translateArabicTerms('أخصائي موارد بشرية')).toBe('hr specialist');
    expect(translateArabicTerms('مدرب شخصي')).toBe('personal trainer');
  });

  it('keeps both English translations and Arabic tokens for matching', () => {
    const normalized = normalizeMultilingualText('مهندس مدني');
    expect(normalized).toContain('civil engineer');
    expect(normalized).toContain('مهندس');
    expect(hasArabic(normalized)).toBe(true);
  });

  it('matches an Arabic job title with an English search query', () => {
    const job = { title: 'مهندس مدني', company: 'شركة قطر للإنشاءات', location: 'الدوحة' };
    expect(matchesJobSearch(job, 'civil engineer')).toBe(true);
    expect(matchesJobSearch(job, 'engineer')).toBe(true);
  });

  it('matches an English job title with an Arabic search query', () => {
    const job = { title: 'Senior Accountant', company: 'Doha Finance', location: 'Doha, Qatar' };
    expect(matchesJobSearch(job, 'محاسب')).toBe(true);
    expect(matchesJobSearch(job, 'محاسب أول')).toBe(true);
    expect(matchesJobSearch(job, 'مهندس مدني')).toBe(false);
    expect(matchesJobSearch({ title: 'Personal Trainer' }, 'مدرب شخصي')).toBe(true);
  });

  it('produces English-first search variants for Arabic queries', () => {
    expect(queryVariants('مهندس مدني')).toEqual(['civil engineer', 'مهندس مدني']);
    expect(queryVariants('project manager')).toEqual(['project manager']);
  });

  it('treats Arabic and English versions of a title as related', () => {
    expect(titlesRelated('Senior Accountant', 'محاسب أول')).toBe(true);
    expect(titlesRelated('Civil Engineer', 'مهندس مدني')).toBe(true);
    expect(titlesRelated('Civil Engineer', 'Sales Manager')).toBe(false);
  });

  it('matches Arabic text against an English term', () => {
    expect(textMatchesQuery('مطلوب محاسب خبرة 5 سنوات', 'accountant')).toBe(true);
    expect(textMatchesQuery('مطلوب محاسب خبرة 5 سنوات', 'experience 5 years')).toBe(true);
  });
});

describe('Phase 4 — explainable match scores', () => {
  const baseProfile = {
    headline: 'Civil Engineer with 6 years in Qatar',
    summary: 'Civil engineer with 6 years of experience in Doha. Skilled in AutoCAD, project management and site supervision.',
    location: 'Doha',
    country: 'Qatar',
    remote_preference: 'onsite',
    work_authorization: 'Valid QID, transferable visa',
    languages: ['Arabic', 'English'],
    desired_seniority: 'senior',
    desired_salary_min: 8000,
    desired_salary_currency: 'QAR',
    desired_titles: ['Civil Engineer', 'Site Engineer'],
    desired_industries: ['Construction'],
    skills: [{ skill_name: 'AutoCAD' }, { skill_name: 'Project Management' }, { skill_name: 'Site Supervision' }],
    years_experience: 6,
  };

  const baseJob = {
    title: 'Civil Engineer',
    company: 'Qatar Construction Co',
    location: 'Doha, Qatar',
    remote_type: 'onsite',
    seniority_level: 'senior',
    industry: 'Construction',
    salary_min: 9000,
    salary_max: 12000,
    salary_currency: 'QAR',
    description: 'We need a civil engineer with AutoCAD and site supervision experience.',
    requirements: ['6+ years experience', 'AutoCAD', 'Site supervision'],
  };

  it('scores an Arabic job title against an English profile', () => {
    const explanation = explainMatchWithRules({ ...baseJob, title: 'مهندس مدني' }, baseProfile);
    const title = explanation.components.find((component) => component.key === 'title_relevance');
    expect(title?.score).toBeGreaterThanOrEqual(80);
    expect(title?.explanation).toContain('Arabic title translated');
  });

  it('returns all nine weighted components that sum to 100', () => {
    const explanation = explainMatchWithRules(baseJob, baseProfile);
    expect(explanation.components).toHaveLength(9);
    expect(explanation.components.reduce((sum, component) => sum + component.weight, 0)).toBe(100);
    const weighted = explanation.components.reduce((sum, component) => sum + component.score * component.weight, 0) / 100;
    expect(explanation.overall).toBe(Math.round(weighted));
    expect(explanation.components.every((component) => component.explanation.length > 0)).toBe(true);
  });

  it('blocks Qatari-nationals-only listings', () => {
    const explanation = explainMatchWithRules({
      ...baseJob,
      description: 'Qatari nationals only. Civil engineer required.',
    }, { ...baseProfile, work_authorization: 'Work visa', visa_status: 'Transferable visa' });
    expect(explanation.blockers.join(' ')).toMatch(/Qatari nationals only/i);
    expect(explanation.recommendation).toBe('skip');
    expect(explanation.components.find((component) => component.key === 'work_auth_fit')?.score).toBe(0);
  });

  it('flags pay below the QAR minimum wage', () => {
    const explanation = explainMatchWithRules({
      ...baseJob,
      salary_min: 1200,
      salary_max: 1500,
    }, baseProfile);
    expect(explanation.blockers.join(' ')).toMatch(/minimum wage/i);
    expect(explanation.components.find((component) => component.key === 'compensation_fit')?.score).toBe(10);
  });

  it('wraps AI component scores with the same weights and per-component reasons', () => {
    const explanation = buildExplanationFromScores({
      hard_requirements_score: 80,
      skill_overlap_score: 90,
      title_relevance_score: 100,
      seniority_fit_score: 70,
      industry_fit_score: 80,
      location_fit_score: 90,
      compensation_fit_score: 60,
      language_fit_score: 90,
      work_auth_fit_score: 80,
    }, {
      method: 'ai',
      componentReasons: { skill_overlap: 'Four of your five skills appear in the listing.' },
      reasons: ['Strong skills fit'],
      blockers: [],
      summary: 'A strong match.',
    });
    expect(explanation.method).toBe('ai');
    expect(explanation.components.find((component) => component.key === 'skill_overlap')?.explanation)
      .toBe('Four of your five skills appear in the listing.');
    expect(explanation.overall).toBe(83);
    expect(explanation.recommendation).toBe('apply');
    expect(Object.keys(scoresFromExplanation(explanation))).toEqual(Object.keys(MATCH_WEIGHTS));
  });

  it('explains neutral scores when data is missing instead of inventing gaps', () => {
    const explanation = explainMatchWithRules({ title: 'Accountant' }, {});
    const compensation = explanation.components.find((component) => component.key === 'compensation_fit');
    expect(compensation?.score).toBe(50);
    expect(compensation?.status).toBe('neutral');
    expect(compensation?.explanation).toMatch(/No salary is listed/i);
  });
});
