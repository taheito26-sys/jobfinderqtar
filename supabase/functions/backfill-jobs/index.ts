import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { classifyJobUrl, computeJobFlags } from "../_shared/job-flags.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

type JobRow = {
  id: string;
  user_id: string;
  created_at: string;
  title?: string | null;
  company?: string | null;
  raw_data?: Record<string, unknown> | null;
  apply_url: string | null;
  source_url: string | null;
  description: string | null;
};

type MatchRow = {
  job_id: string;
};

type JobError = {
  job_id: string;
  stage: "hydrate" | "hydrate_fallback" | "score";
  status?: number;
  message: string;
};

const DEFAULT_BATCH_LIMIT = 10;
const MAX_BATCH_LIMIT = 25;
const MAX_ERRORS_RETURNED = 10;
const MAX_JOBS_SCANNED = 1000;

function hasMeaningfulDescription(value?: string | null) {
  return Boolean(String(value || "").trim().length >= 250);
}

function needsHydration(job: JobRow) {
  const url = String(job.apply_url || job.source_url || "").trim();
  return !hasMeaningfulDescription(job.description) && Boolean(url);
}

function clip(value: unknown, max = 200) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return (text || "").slice(0, max);
}

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function invokeFunction(functionName: string, serviceRoleKey: string, payload: Record<string, unknown>) {
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/${functionName}`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }

  return { ok: res.ok, status: res.status, data };
}

function parseBatchLimit(raw: unknown) {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_BATCH_LIMIT;
  return Math.min(Math.floor(parsed), MAX_BATCH_LIMIT);
}

// PostgREST does not URL-decode values inside filter expressions, so the cursor
// timestamp must not contain a "+00:00" offset (the "+" breaks parsing).
function cursorToIso(ts: string) {
  if (/[zZ]$/.test(ts)) return ts;
  if (/\+00(:00)?$/.test(ts)) return ts.replace(/\+00(:00)?$/, "Z");
  const parsed = new Date(ts);
  return Number.isNaN(parsed.getTime()) ? ts : parsed.toISOString();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ success: false, error: "Missing authorization" }, 401);

    const body = await req.json().catch(() => ({} as Record<string, unknown>));
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!serviceRoleKey) throw new Error("Missing service role key");

    const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : authHeader;
    const isServiceRole = bearerToken === serviceRoleKey;

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      serviceRoleKey
    );

    // Callers must be either the service role (system/scheduled runs) or a signed-in user.
    // Anonymous calls used to fall through to an unscoped query over every user's jobs.
    let scopeUserId: string | null = null;

    if (!isServiceRole) {
      const userClient = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_ANON_KEY")!,
        { global: { headers: { Authorization: authHeader } } }
      );
      const { data: { user }, error: authError } = await userClient.auth.getUser().catch(() => ({
        data: { user: null },
        error: new Error("auth failed"),
      }));
      if (authError || !user) {
        return json({ success: false, error: "Unauthorized" }, 401);
      }
      scopeUserId = user.id;
    } else if (typeof body.user_id === "string" && body.user_id.trim()) {
      scopeUserId = body.user_id.trim();
    }

    const jobIds: string[] = Array.isArray(body.job_ids)
      ? [...new Set((body.job_ids as unknown[]).map((id: unknown) => String(id || "").trim()).filter(Boolean))]
      : [];
    const batchLimit = parseBatchLimit(body.limit);

    let cursorTs: string | null = null;
    let cursorId: string | null = null;
    const cursorRaw = typeof body.cursor === "string" ? body.cursor.trim() : "";
    if (cursorRaw.includes("|")) {
      const [ts, id] = cursorRaw.split("|");
      if (ts && id) {
        cursorTs = ts;
        cursorId = id;
      }
    }

    let jobsQuery = admin
      .from("jobs")
      .select("id, user_id, created_at, title, company, raw_data, apply_url, source_url, description")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(MAX_JOBS_SCANNED);

    if (jobIds.length > 0) {
      jobsQuery = jobsQuery.in("id", jobIds);
      if (scopeUserId) jobsQuery = jobsQuery.eq("user_id", scopeUserId);
    } else {
      if (scopeUserId) jobsQuery = jobsQuery.eq("user_id", scopeUserId);
      if (cursorTs && cursorId) {
        const ts = cursorToIso(cursorTs);
        const id = cursorId;
        jobsQuery = jobsQuery.or(`created_at.lt.${ts},and(created_at.eq.${ts},id.lt.${id})`);
      }
    }

    const [jobsRes, matchesRes] = await Promise.all([
      jobsQuery,
      scopeUserId
        ? admin.from("job_matches").select("job_id").eq("user_id", scopeUserId)
        : admin.from("job_matches").select("job_id"),
    ]);

    if (jobsRes.error) throw jobsRes.error;
    if (matchesRes.error) throw matchesRes.error;

    const jobs = (jobsRes.data ?? []) as JobRow[];
    const matchIds = new Set((matchesRes.data ?? []).map((match: MatchRow) => match.job_id));

    const targets = jobs
      .filter((job) => !hasMeaningfulDescription(job.description) || !matchIds.has(job.id))
      // Hydration targets first: they make progress even when scoring is unavailable
      // (e.g. no AI key), so unmatched jobs cannot starve them out of the batch window.
      .sort((a, b) => Number(needsHydration(b)) - Number(needsHydration(a)));
    const batch = targets.slice(0, batchLimit);
    const remaining = Math.max(targets.length - batch.length, 0);

    const errors: JobError[] = [];
    const failedJobs = new Set<string>();
    let hydrated = 0;
    let scored = 0;
    let skipped = 0;
    let hydrateFailed = 0;
    let scoreFailed = 0;

    const recordError = (jobId: string, stage: "hydrate" | "hydrate_fallback" | "score", message: unknown, status?: number) => {
      failedJobs.add(jobId);
      if (errors.length < MAX_ERRORS_RETURNED) {
        errors.push({ job_id: jobId, stage, status, message: clip(message) });
      }
    };

    for (const job of batch) {
      const url = String(job.apply_url || job.source_url || "").trim();
      const jobNeedsHydration = needsHydration(job);

      // Refresh signals on every processed row (covers rows imported before
      // flags existed) and never spend a scrape credit on a search page.
      try {
        await admin
          .from("jobs")
          .update({
            raw_data: {
              ...(job.raw_data ?? {}),
              flags: computeJobFlags({
                title: job.title,
                company: job.company,
                description: job.description,
                url,
              }),
            },
          })
          .eq("id", job.id);
      } catch (flagError) {
        console.warn(`[backfill-jobs] flag update failed for ${job.id}:`, flagError);
      }

      if (classifyJobUrl(url).isListing) {
        skipped += 1;
        continue;
      }
      const needsScore = !matchIds.has(job.id) || jobNeedsHydration;

      if (jobNeedsHydration) {
        try {
          const hydrateResult = await invokeFunction("scrape-job-url", serviceRoleKey, {
            user_id: job.user_id,
            job_id: job.id,
            url,
          });

          if (hydrateResult.ok && !hydrateResult.data?.error) hydrated += 1;
          else if (hydrateResult.data?.fallback) {
            skipped += 1;
            recordError(
              job.id,
              "hydrate_fallback",
              hydrateResult.data?.message || hydrateResult.data?.error || "scraper returned fallback",
              hydrateResult.status
            );
          }
          else {
            hydrateFailed += 1;
            recordError(
              job.id,
              "hydrate",
              hydrateResult.data?.error || hydrateResult.data?.message || "hydration failed",
              hydrateResult.status
            );
          }
        } catch (err: any) {
          hydrateFailed += 1;
          recordError(job.id, "hydrate", err?.message || "hydration threw", 0);
        }
      }

      if (needsScore) {
        try {
          const scoreResult = await invokeFunction("score-job", serviceRoleKey, {
            user_id: job.user_id,
            job_id: job.id,
          });

          if (scoreResult.ok && !scoreResult.data?.error) scored += 1;
          else {
            scoreFailed += 1;
            recordError(job.id, "score", scoreResult.data?.error || "scoring failed", scoreResult.status);
          }
        } catch (err: any) {
          scoreFailed += 1;
          recordError(job.id, "score", err?.message || "scoring threw", 0);
        }
      }
    }

    const failed = failedJobs.size;
    const lastJob = batch[batch.length - 1];
    const nextCursor = lastJob ? `${lastJob.created_at}|${lastJob.id}` : null;

    console.log(
      `[backfill-jobs] user=${scopeUserId || "ALL"} scanned=${jobs.length} targets=${targets.length} ` +
      `processed=${batch.length} hydrated=${hydrated} scored=${scored} skipped=${skipped} failed=${failed}`
    );

    return json({
      success: true,
      hydrated,
      scored,
      skipped,
      failed,
      hydrate_failed: hydrateFailed,
      score_failed: scoreFailed,
      processed: batch.length,
      remaining,
      has_more: remaining > 0,
      next_cursor: remaining > 0 ? nextCursor : null,
      errors,
    });
  } catch (error: any) {
    console.error("backfill-jobs error:", error);
    return json({ success: false, error: error?.message || "Backfill failed" }, 400);
  }
});
