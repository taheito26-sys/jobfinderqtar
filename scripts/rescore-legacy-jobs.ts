/**
 * Bulk re-score legacy job matches so every existing score gets a Phase 4
 * explanation. The script only targets rows in `job_matches` whose job has no
 * `raw_data.match_explanation`, then calls score-job with force_rules=true so
 * the backfill is fast, deterministic and never spends a user's AI credits.
 *
 * Usage (service role / secret key required):
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *     deno run --allow-net --allow-env scripts/rescore-legacy-jobs.ts
 *
 * Optional environment variables:
 *   USER_ID=<uuid>   only re-score one user's matches
 *   CONCURRENCY=3    parallel score-job calls (default 3, max 8)
 *   MAX_JOBS=0       cap the number of jobs (0 = all)
 *   DRY_RUN=1        list targets without writing
 *
 * Safe to re-run: rows that already have an explanation are skipped.
 */
const url = Deno.env.get('SUPABASE_URL')?.replace(/\/$/, '');
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const onlyUserId = Deno.env.get('USER_ID')?.trim() || null;
const dryRun = Deno.env.get('DRY_RUN') === '1';
const maxJobs = Math.max(0, Number(Deno.env.get('MAX_JOBS') || 0));
const concurrency = Math.min(8, Math.max(1, Number(Deno.env.get('CONCURRENCY') || 3)));

if (!url || !key) {
  console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  Deno.exit(1);
}

const headers = {
  apikey: key,
  Authorization: `Bearer ${key}`,
  'Content-Type': 'application/json',
};

type MatchRow = {
  user_id: string;
  job_id: string;
  overall_score: number | null;
  scored_at: string | null;
};

type JobRow = {
  id: string;
  title: string | null;
  raw_data: Record<string, unknown> | null;
};

type Target = {
  user_id: string;
  job_id: string;
  title: string | null;
  old_score: number | null;
};

type Failure = {
  user_id: string;
  job_id: string;
  title: string | null;
  status?: number;
  error: string;
};

async function rest<T>(path: string): Promise<T> {
  const response = await fetch(`${url}/rest/v1/${path}`, { headers });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`REST ${response.status}: ${text.slice(0, 300)}`);
  }
  return (text ? JSON.parse(text) : []) as T;
}

async function loadMatches(): Promise<MatchRow[]> {
  const pageSize = 1000;
  const rows: MatchRow[] = [];
  let offset = 0;
  while (true) {
    const filter = onlyUserId ? `&user_id=eq.${encodeURIComponent(onlyUserId)}` : '';
    const page = await rest<MatchRow[]>(
      `job_matches?select=user_id,job_id,overall_score,scored_at&order=user_id.asc,job_id.asc&limit=${pageSize}&offset=${offset}${filter}`,
    );
    rows.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }
  return rows;
}

async function loadJobs(ids: string[]): Promise<Map<string, JobRow>> {
  const jobs = new Map<string, JobRow>();
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const rows = await rest<JobRow[]>(
      `jobs?select=id,title,raw_data&id=in.(${chunk.join(',')})`,
    );
    for (const row of rows) jobs.set(row.id, row);
  }
  return jobs;
}

function hasExplanation(job: JobRow | undefined): boolean {
  return Boolean(job?.raw_data && (job.raw_data as Record<string, unknown>).match_explanation);
}

const matches = await loadMatches();
const uniqueJobIds = [...new Set(matches.map((match) => match.job_id))];
const jobs = await loadJobs(uniqueJobIds);

const missingJobs = uniqueJobIds.filter((id) => !jobs.has(id));
let targets: Target[] = matches
  .filter((match) => !hasExplanation(jobs.get(match.job_id)))
  .map((match) => ({
    user_id: match.user_id,
    job_id: match.job_id,
    title: jobs.get(match.job_id)?.title ?? null,
    old_score: match.overall_score,
  }));

if (maxJobs > 0) targets = targets.slice(0, maxJobs);

const byUser = new Map<string, number>();
for (const target of targets) {
  byUser.set(target.user_id, (byUser.get(target.user_id) || 0) + 1);
}

console.log(`Loaded ${matches.length} legacy matches (${uniqueJobIds.length} unique jobs)`);
console.log(`Targets missing explanations: ${targets.length}`);
for (const [userId, count] of [...byUser.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${userId}: ${count}`);
}
if (missingJobs.length > 0) {
  console.log(`Skipped ${missingJobs.length} matches whose job row is missing`);
}
if (dryRun) {
  for (const target of targets) {
    console.log(`[dry-run] ${target.user_id} ${target.job_id} ${target.title || ''}`);
  }
  Deno.exit(0);
}
if (targets.length === 0) {
  console.log('Nothing to re-score.');
  Deno.exit(0);
}

let cursor = 0;
let succeeded = 0;
const failures: Failure[] = [];

async function worker() {
  while (true) {
    const index = cursor++;
    if (index >= targets.length) return;
    const target = targets[index];
    try {
      const response = await fetch(`${url}/functions/v1/score-job`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          user_id: target.user_id,
          job_id: target.job_id,
          force_rules: true,
        }),
        signal: AbortSignal.timeout(120_000),
      });
      const text = await response.text();
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text.slice(0, 300) };
      }
      if (!response.ok || data?.error) {
        failures.push({
          user_id: target.user_id,
          job_id: target.job_id,
          title: target.title,
          status: response.status,
          error: String(data?.error || data?.raw || 'scoring failed').slice(0, 300),
        });
        console.error(`FAIL ${target.job_id} (${target.title || 'untitled'}): ${response.status} ${data?.error || data?.raw || ''}`);
      } else {
        succeeded += 1;
        const method = data?.scoring_method || data?.score_explanation?.method || 'unknown';
        console.log(`[${succeeded + failures.length}/${targets.length}] ${target.job_id} ${target.title || ''} -> ${data?.overall_score} (${method})`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push({
        user_id: target.user_id,
        job_id: target.job_id,
        title: target.title,
        error: message.slice(0, 300),
      });
      console.error(`FAIL ${target.job_id} (${target.title || 'untitled'}): ${message}`);
    }
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));

const afterJobs = await loadJobs([...new Set(targets.map((target) => target.job_id))]);
const stillMissing = targets.filter((target) => !hasExplanation(afterJobs.get(target.job_id)));

console.log('');
console.log(`Re-scored: ${succeeded}`);
console.log(`Failed: ${failures.length}`);
console.log(`Still missing explanations: ${stillMissing.length}`);
for (const target of stillMissing) {
  console.log(`  missing ${target.user_id} ${target.job_id} ${target.title || ''}`);
}
if (failures.length > 0) {
  console.log('Failures:');
  for (const failure of failures) {
    console.log(`  ${failure.user_id} ${failure.job_id} ${failure.title || ''} status=${failure.status ?? '-'} ${failure.error}`);
  }
  Deno.exit(1);
}
