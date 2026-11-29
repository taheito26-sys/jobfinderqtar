import { describe, expect, it } from 'vitest';
import { classifyJobUrl, computeJobFlags, hasScamWarning } from '../../supabase/functions/_shared/job-flags';

describe('classifyJobUrl', () => {
  it('flags Indeed listing pages but not detail pages', () => {
    expect(classifyJobUrl('https://qa.indeed.com/q-infrastructure-architect-jobs.html').isListing).toBe(true);
    expect(classifyJobUrl('https://qa.indeed.com/viewjob?jk=abc123').isListing).toBe(false);
  });

  it('flags Bayt listing pages but not numbered job details', () => {
    expect(classifyJobUrl('https://www.bayt.com/en/qatar/jobs/').isListing).toBe(true);
    expect(classifyJobUrl('https://www.bayt.com/en/qatar/jobs/senior-accountant-4678901/').isListing).toBe(false);
  });

  it('flags LinkedIn search and keeps job view pages', () => {
    expect(classifyJobUrl('https://www.linkedin.com/jobs/search?keywords=qa').isListing).toBe(true);
    expect(classifyJobUrl('https://www.linkedin.com/jobs/view/4012345678/').isListing).toBe(false);
  });

  it('flags GulfTalent index and keeps /jobs/at/ details', () => {
    expect(classifyJobUrl('https://www.gulftalent.com/qatar/jobs').isListing).toBe(true);
    expect(classifyJobUrl('https://www.gulftalent.com/qatar/jobs/at/acme-accountant-123456').isListing).toBe(false);
  });

  it('flags Naukrigulf search pages and keeps -J details', () => {
    expect(classifyJobUrl('https://www.naukrigulf.com/infrastructure-architect-jobs-in-qatar').isListing).toBe(true);
    expect(classifyJobUrl('https://www.naukrigulf.com/infrastructure-architect-6-to-10-years-naukri-J56890123').isListing).toBe(false);
  });
});

describe('computeJobFlags', () => {
  it('detects Qatar-specific eligibility signals', () => {
    const flags = computeJobFlags({
      title: 'Receptionist',
      company: 'Doha Clinic',
      description: 'Female candidates only. Must be currently in Qatar with a valid QID and transferable visa. Arabic required.',
    });
    const codes = flags.eligibility.map((flag) => flag.code);
    expect(codes).toContain('gender_female_only');
    expect(codes).toContain('in_country_required');
    expect(codes).toContain('arabic_required');
  });

  it('detects Qatari nationals and sponsorship', () => {
    const flags = computeJobFlags({
      title: 'HR Officer',
      company: 'Qatari Employer',
      description: 'Open to Qatari nationals only. Visa sponsorship offered for the right candidate.',
    });
    const codes = flags.eligibility.map((flag) => flag.code);
    expect(codes).toContain('qatari_nationals_only');
    expect(codes).toContain('visa_sponsorship');
  });

  it('flags scam and outdated NOC signals', () => {
    const flags = computeJobFlags({
      title: 'Driver',
      company: 'Fast Hire',
      description: 'WhatsApp only. Send passport copy and pay a visa fee of QAR 500. NOC required from current employer.',
    });
    const codes = flags.warnings.map((flag) => flag.code);
    expect(codes).toContain('whatsapp_only');
    expect(codes).toContain('passport_copy');
    expect(codes).toContain('fee_request');
    expect(codes).toContain('noc_required');
    expect(hasScamWarning(flags)).toBe(true);
  });

  it('keeps clean postings clean', () => {
    const flags = computeJobFlags({
      title: 'Software Engineer',
      company: 'Tech Qatar',
      description: 'Build web applications with React and TypeScript. Competitive salary.',
    });
    expect(flags.eligibility).toHaveLength(0);
    expect(flags.warnings).toHaveLength(0);
    expect(hasScamWarning(flags)).toBe(false);
  });
});
