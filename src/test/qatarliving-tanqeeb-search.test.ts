import { describe, expect, it } from 'vitest';
import {
  parseQatarLivingJobHtml,
  parseQatarLivingRelativeDate,
  parseQatarLivingSearchHtml,
} from '../../supabase/functions/_shared/qatarliving-search';
import { parseTanqeebHtml } from '../../supabase/functions/_shared/tanqeeb-search';

const CARD = (id: string, slug: string, title: string, company: string, location: string) => `
<div data-ad-type="job" data-ad-id="${id}" data-job-id="${id}" data-company-id="c1" class="card">
  <a href="/en/jobs/jobs/profile/${slug}" style="display:contents">
    <h3 class="title">${title}</h3>
    <p title="${company}" class="company">${company}</p>
    <span class="loc">${location}</span>
    <span>Full-Time</span><span>On-Site</span><span>3 hours ago</span>
  </a>
</div>`;

describe('parseQatarLivingSearchHtml', () => {
  const html = `
    <html><body>
      ${CARD('id-1', 'accountant-110', 'Accountant', 'Economic Group', 'Doha, Qatar')}
      ${CARD('id-2', 'lab-qc', 'Lab QC', 'Qatar Labs', 'Al Wakrah, Qatar')}
      ${CARD('id-1', 'accountant-110', 'Accountant', 'Economic Group', 'Doha, Qatar')}
    </body></html>`;

  it('extracts title, company, location and apply URL', () => {
    const jobs = parseQatarLivingSearchHtml(html, new Date('2026-11-30T10:00:00Z'));
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      title: 'Accountant',
      company: 'Economic Group',
      location: 'Doha, Qatar',
      apply_url: 'https://www.qatarliving.com/en/jobs/jobs/profile/accountant-110',
      external_id: 'id-1',
      employment_type: 'full-time',
      remote_type: 'onsite',
    });
    expect(jobs[1].location).toBe('Al Wakrah, Qatar');
  });

  it('converts relative dates', () => {
    const jobs = parseQatarLivingSearchHtml(html, new Date('2026-11-30T10:00:00Z'));
    expect(jobs[0].source_created_at).toBe('2026-11-30T07:00:00.000Z');
  });

  it('prefers the ItemList URL when a card href is misaligned', () => {
    const html = `
      <script type="application/ld+json">
      {"@type":"ItemList","itemListElement":[
        {"@type":"ListItem","name":"Group Finance Manager Wanted for Holding","url":"https://www.qatarliving.com/en/jobs/jobs/profile/group-finance-manager-wanted-for-holding"}
      ]}
      </script>
      ${CARD('id-9', 'vice-president-middle', 'Group Finance Manager Wanted for Holding', 'Confidential', 'Doha, Qatar')}`;
    const jobs = parseQatarLivingSearchHtml(html);
    expect(jobs[0].apply_url).toBe('https://www.qatarliving.com/en/jobs/jobs/profile/group-finance-manager-wanted-for-holding');
  });

  it('uses the wrapping anchor when cards are rendered inside their links (Firecrawl HTML)', () => {
    const wrapped = (slug: string, title: string) => `
      <a href="https://www.qatarliving.com/en/jobs/jobs/profile/${slug}" style="display: contents;">
        <div data-ad-type="job" data-job-id="${slug}" class="card">
          <h3>${title}</h3><p title="Co">Co</p><span>Doha, Qatar</span><span>2 days ago</span>
        </div>
      </a>`;
    const html = wrapped('accountant-109', 'Accountant') + wrapped('senior-accountant-6', 'Senior Accountant');
    const jobs = parseQatarLivingSearchHtml(html);
    expect(jobs.map((j) => j.title)).toEqual(['Accountant', 'Senior Accountant']);
    expect(jobs.map((j) => j.apply_url.split('/').pop())).toEqual(['accountant-109', 'senior-accountant-6']);
  });

  it('ignores non-job cards and cards without a title', () => {
    const jobs = parseQatarLivingSearchHtml('<div data-ad-type="banner"></div>');
    expect(jobs).toHaveLength(0);
  });
});

describe('parseQatarLivingRelativeDate', () => {
  const now = new Date('2026-11-30T10:00:00Z');

  it('handles minutes, days and weeks', () => {
    expect(parseQatarLivingRelativeDate('10 minutes ago', now)).toBe('2026-11-30T09:50:00.000Z');
    expect(parseQatarLivingRelativeDate('2 days ago', now)).toBe('2026-11-28T10:00:00.000Z');
    expect(parseQatarLivingRelativeDate('1 week ago', now)).toBe('2026-11-23T10:00:00.000Z');
  });

  it('handles "a month ago"', () => {
    expect(parseQatarLivingRelativeDate('a month ago', now)).toBe('2026-10-31T10:00:00.000Z');
  });

  it('handles today/yesterday', () => {
    expect(parseQatarLivingRelativeDate('Just now', now)).toBe('2026-11-30T10:00:00.000Z');
    expect(parseQatarLivingRelativeDate('Yesterday', now)).toBe('2026-11-29T10:00:00.000Z');
  });

  it('returns null for unknown text', () => {
    expect(parseQatarLivingRelativeDate('Promoted', now)).toBeNull();
  });
});

describe('parseQatarLivingJobHtml', () => {
  const html = `
    <html><head>
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "JobPosting",
        "title": "Accountant",
        "description": "<p>Role Summary</p><ul><li>Reconcile accounts</li><li>Process payroll</li></ul>",
        "datePosted": "2026-11-29T08:00:00Z",
        "employmentType": "FULL_TIME",
        "hiringOrganization": { "name": "Economic Group" },
        "jobLocation": { "address": { "addressLocality": "Doha", "addressCountry": "QA" } },
        "baseSalary": { "currency": "QAR", "value": { "minValue": 8000, "maxValue": 10000 } }
      }
      </script>
    </head></html>`;

  it('parses the JobPosting JSON-LD block', () => {
    const job = parseQatarLivingJobHtml(html, 'https://www.qatarliving.com/en/jobs/jobs/profile/accountant-110');
    expect(job).toMatchObject({
      title: 'Accountant',
      company: 'Economic Group',
      location: 'Doha, Qatar',
      salary_min: 8000,
      salary_max: 10000,
      salary_currency: 'QAR',
      source_created_at: '2026-11-29T08:00:00.000Z',
    });
    expect(String(job?.description)).toContain('Role Summary');
    expect(String(job?.description)).toContain('Reconcile accounts');
  });

  it('returns null when no JobPosting block exists', () => {
    expect(parseQatarLivingJobHtml('<html></html>', 'https://x')).toBeNull();
  });

  it('falls back to visible markup when Firecrawl strips the JSON-LD', () => {
    const html = `
      <html><body>
        <nav>Jobs / Finance</nav>
        <h1>Accountant</h1>
        <a href="https://www.qatarliving.com/company/qatarliving-com">Qatar Living</a>
        <div>Doha, Qatar</div>
        <p>QAR 3,500 - 5,000 per month</p>
        <span>Posted 3 days ago</span>
        <h2>Job Description</h2>
        <p>We are looking for an experienced Accountant with construction industry experience and a valid driving licence.</p>
        <h2>Similar Jobs</h2>
        <div>Other Accountant at Another Company</div>
      </body></html>`;
    const job = parseQatarLivingJobHtml(
      html,
      'https://www.qatarliving.com/en/jobs/jobs/profile/accountant-107',
    );
    expect(job).toMatchObject({
      title: 'Accountant',
      company: 'Qatar Living',
      location: 'Doha, Qatar',
      salary_min: 3500,
      salary_max: 5000,
      salary_currency: 'QAR',
      source_created_at: '3 days ago',
    });
    expect(String(job?.description)).toContain('construction industry');
    expect(String(job?.description)).not.toContain('Similar Jobs');
  });
});

describe('parseTanqeebHtml', () => {
  it('parses JobPosting JSON-LD blocks', () => {
    const html = `
      <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"JobPosting","title":"Civil Engineer",
       "url":"https://www.tanqeeb.com/en/job/civil-engineer-123456",
       "datePosted":"2026-11-25",
       "hiringOrganization":{"name":"Doha Contracting"},
       "jobLocation":{"address":{"addressLocality":"Doha","addressCountry":"QA"}}}
      </script>`;
    const jobs = parseTanqeebHtml(html);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      title: 'Civil Engineer',
      company: 'Doha Contracting',
      location: 'Doha, Qatar',
      apply_url: 'https://www.tanqeeb.com/en/job/civil-engineer-123456',
    });
  });

  it('falls back to job anchors when no JSON-LD exists', () => {
    const html = `<a href="/en/job/site-supervisor-998877">Site Supervisor</a>`;
    const jobs = parseTanqeebHtml(html);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].title).toBe('Site Supervisor');
    expect(jobs[0].apply_url).toBe('https://www.tanqeeb.com/en/job/site-supervisor-998877');
  });
});
