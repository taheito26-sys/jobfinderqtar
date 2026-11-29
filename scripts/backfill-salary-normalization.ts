/**
 * One-off backfill: normalize QAR salaries for jobs imported before Phase 3.
 *
 * Usage (service role key required):
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *     deno run --allow-net --allow-env scripts/backfill-salary-normalization.ts
 *
 * Safe to re-run: jobs that already have a stored normalized salary are skipped.
 */
import { normalizeSalary } from '../supabase/functions/_shared/salary-normalizer.ts';

const url = Deno.env.get('SUPABASE_URL');
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
if (!url || !key) {
  console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  Deno.exit(1);
}

const headers = {
  apikey: key,
  Authorization: `Bearer ${key}`,
  'Content-Type': 'application/json',
};

type JobRow = {
  id: string;
  title: string | null;
  description: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  raw_data: Record<string, unknown> | null;
};

const response = await fetch(
  `${url}/rest/v1/jobs?select=id,title,description,salary_min,salary_max,salary_currency,raw_data&limit=1000`,
  { headers },
);
if (!response.ok) {
  console.error('Failed to load jobs:', response.status, await response.text());
  Deno.exit(1);
}
const jobs = await response.json() as JobRow[];
console.log(`Loaded ${jobs.length} jobs`);

let updated = 0;
let skipped = 0;
let belowMinimum = 0;

for (const job of jobs) {
  const raw = (job.raw_data || {}) as Record<string, any>;
  if (job.salary_min !== null || job.salary_max !== null || raw.salary) {
    skipped += 1;
    continue;
  }
  const salary = normalizeSalary({
    salary_min: job.salary_min,
    salary_max: job.salary_max,
    salary_currency: job.salary_currency,
    description: job.description,
    title: job.title,
  });
  if (!salary) {
    skipped += 1;
    continue;
  }

  const flags = (raw.flags || {}) as Record<string, any>;
  const warnings = Array.isArray(flags.warnings) ? [...flags.warnings] : [];
  if (salary.below_minimum) {
    belowMinimum += 1;
    if (!warnings.some((warning) => warning?.code === 'below_minimum_wage')) {
      warnings.push({
        code: 'below_minimum_wage',
        label: "Pay is below Qatar's QAR 1,800/month minimum wage",
        severity: 'warning',
      });
    }
  }

  const patch = await fetch(`${url}/rest/v1/jobs?id=eq.${job.id}`, {
    method: 'PATCH',
    headers: { ...headers, Prefer: 'return=minimal' },
    body: JSON.stringify({
      salary_min: salary.min,
      salary_max: salary.max,
      salary_currency: salary.currency,
      raw_data: {
        ...raw,
        salary: {
          min: salary.min,
          max: salary.max,
          currency: salary.currency,
          period: salary.period,
          package_type: salary.package_type,
          below_minimum: salary.below_minimum,
          straddles_minimum: salary.straddles_minimum,
          original: salary.original,
        },
        flags: { ...flags, warnings },
      },
    }),
  });
  if (!patch.ok) {
    console.error(`Failed to update ${job.id}:`, patch.status, await patch.text());
    continue;
  }
  updated += 1;
  if (updated % 25 === 0) console.log(`Updated ${updated}...`);
}

console.log(`Done. updated=${updated} skipped=${skipped} below_minimum=${belowMinimum}`);
