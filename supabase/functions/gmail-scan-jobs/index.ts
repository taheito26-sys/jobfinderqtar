/**
 * gmail-scan-jobs edge function
 *
 * Scans the user's Gmail for job-alert digests (NaukriGulf, LinkedIn, Bayt,
 * GulfTalent), parses the jobs they list, and imports new ones.
 *
 * Request body:
 *   { days?: number, limit?: number, dryRun?: boolean }
 *
 * Response:
 *   { success, messages_scanned, jobs_found, jobs_imported, jobs_skipped, results[] }
 *
 * Digests are region-wide, so roles outside Qatar are imported but flagged
 * (is_local=false, country set) rather than dropped — a strong Dubai role stays
 * visible while profile scoring ranks Qatar roles above it.
 */
import { computeJobFlags } from '../_shared/job-flags.ts';

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import {
  buildJobAlertQuery,
  buildNaukriGulfQuery,
  getMessage,
  listMessageIds,
  refreshAccessToken,
} from "../_shared/gmail-client.ts";
import { parseJobEmail } from "../_shared/email-job-parsers.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/**
 * Dedupe key for a link, ignoring query strings and tracking params.
 * Indeed keeps the job identity in ?jk=, so that one parameter is preserved.
 */
function urlKey(url: string | undefined): string {
  const raw = (url || "").trim();
  try {
    const parsed = new URL(raw);
    const jk = parsed.searchParams.get("jk");
    return `${parsed.origin}${parsed.pathname}${jk ? `?jk=${jk}` : ""}`.toLowerCase();
  } catch {
    return raw.split("?")[0].toLowerCase();
  }
}

/** Fallback identity for digests that carry no link. */
function identityKey(title: string, company: string): string {
  return `${title.trim().toLowerCase()}|${company.trim().toLowerCase()}`;
}

/** "Acme Careers <jobs@acme.com>" -> "acme.com", used to label unknown senders. */
function senderDomain(from: string): string {
  const match = String(from || "").match(/@([a-z0-9.-]+\.[a-z]{2,})/i);
  return match ? match[1].toLowerCase() : "other";
}

/**
 * Load the user's existing jobs once and answer duplicate checks in memory.
 * The previous implementation ran two queries per parsed job, which is far too
 * slow when one NaukriGulf digest alone lists 15 roles.
 */
async function loadExistingKeys(
  admin: ReturnType<typeof createClient>,
  userId: string,
): Promise<{ urls: Set<string>; identities: Set<string> }> {
  const urls = new Set<string>();
  const identities = new Set<string>();
  const pageSize = 1000;
  for (let from = 0; from < 20000; from += pageSize) {
    const { data, error } = await admin
      .from("jobs")
      .select("apply_url,title,company")
      .eq("user_id", userId)
      .range(from, from + pageSize - 1);
    if (error) {
      console.warn("[gmail-scan] Could not preload jobs for dedupe:", error.message);
      break;
    }
    for (const row of data || []) {
      const key = urlKey(row.apply_url as string | undefined);
      if (key) urls.add(key);
      identities.add(identityKey(String(row.title || ""), String(row.company || "")));
    }
    if ((data || []).length < pageSize) break;
  }
  return { urls, identities };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Missing authorization" }, 401);

    const supabaseClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );

    const { data: { user }, error: authError } = await supabaseClient.auth.getUser();
    if (authError || !user) return json({ error: "Unauthorized" }, 401);

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const body = await req.json().catch(() => ({}));
    const days = Math.min(Math.max(Number(body?.days) || 14, 1), 90);
    const limit = Math.min(Math.max(Number(body?.limit) || 25, 1), 100);
    const dryRun = body?.dryRun === true;
    // Optional single-sender scan, e.g. { sender: "naukrigulf.com" }.
    const sender = typeof body?.sender === "string" ? body.sender.trim() : "";

    // ── Load the grant ──────────────────────────────────────────────────────
    const { data: connection } = await admin
      .from("gmail_connections")
      .select("refresh_token")
      .eq("user_id", user.id)
      .maybeSingle();

    if (!connection?.refresh_token) {
      return json({ error: "Gmail is not connected", code: "not_connected" }, 400);
    }

    let accessToken: string;
    try {
      const tokens = await refreshAccessToken(connection.refresh_token as string);
      accessToken = tokens.access_token;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      // A revoked grant cannot be recovered without re-consent.
      await admin
        .from("gmail_connections")
        .update({ last_scan_status: "error", last_scan_message: message })
        .eq("user_id", user.id);
      return json({ error: "Gmail access expired — reconnect Gmail", detail: message }, 401);
    }

    // ── Scan ────────────────────────────────────────────────────────────────
    const query = buildJobAlertQuery(days);
    console.log(`[gmail-scan] user=${user.id} query="${query}" sender="${sender}" limit=${limit}`);

    // Look further back than one run can import: the newest messages are
    // already recorded after the first scan, so a window of limit×4 lets each
    // later run move on to older alerts instead of re-reading the same page.
    const scanWindow = Math.min(limit * 4, 500);
    const messageIds: string[] = [];
    try {
      if (sender) {
        messageIds.push(
          ...(await listMessageIds(accessToken, `from:${sender} newer_than:${days}d`, scanWindow)),
        );
      } else {
        // NaukriGulf digests carry the most roles, so they are listed first: a
        // capped run then never spends its budget on LinkedIn noise before it
        // reaches the NaukriGulf alerts.
        const naukriIds = await listMessageIds(accessToken, buildNaukriGulfQuery(days), scanWindow);
        const allIds = await listMessageIds(accessToken, query, scanWindow);
        const collected = new Set<string>();
        for (const id of [...naukriIds, ...allIds]) {
          if (collected.has(id)) continue;
          collected.add(id);
          messageIds.push(id);
          if (messageIds.length >= scanWindow) break;
        }
      }
    } catch (listErr: unknown) {
      const listMessage = listErr instanceof Error ? listErr.message : String(listErr);
      if (listMessage.includes("accessNotConfigured") || listMessage.includes("SERVICE_DISABLED")) {
        await admin
          .from("gmail_connections")
          .update({
            last_scan_status: "error",
            last_scan_message: "Gmail API is disabled for the Google Cloud project",
            updated_at: new Date().toISOString(),
          })
          .eq("user_id", user.id);
        return json({
          error: "The Gmail API is switched off for this Google Cloud project",
          code: "gmail_api_disabled",
          detail:
            "Enable Gmail API at https://console.cloud.google.com/apis/library/gmail.googleapis.com for the project that owns the OAuth client, then scan again.",
        }, 400);
      }
      throw listErr;
    }
    console.log(`[gmail-scan] ${messageIds.length} candidate messages`);

    // Skip messages already processed in an earlier scan.
    const { data: seenRows } = await admin
      .from("gmail_scanned_messages")
      .select("message_id")
      .eq("user_id", user.id)
      .in("message_id", messageIds.length > 0 ? messageIds : ["__none__"]);

    const seen = new Set((seenRows || []).map((row) => row.message_id as string));
    const pending = messageIds.filter((id) => !seen.has(id)).slice(0, limit);

    let jobsFound = 0;
    let jobsImported = 0;
    let jobsSkipped = 0;
    const results: Array<Record<string, unknown>> = [];
    const existing = dryRun
      ? { urls: new Set<string>(), identities: new Set<string>() }
      : await loadExistingKeys(admin, user.id);

    // Jobs are inserted in batches so a 60-digest scan stays inside the
    // function's time budget instead of issuing 700+ round trips.
    const pendingInserts: Array<Record<string, unknown> & { __messageId: string }> = [];
    const importedPerMessage = new Map<string, number>();

    const flushInserts = async () => {
      if (pendingInserts.length === 0) return;
      const batch = pendingInserts.splice(0, pendingInserts.length);
      const rows = batch.map(({ __messageId: _ignored, ...row }) => row);
      const { error: batchError } = await admin.from("jobs").insert(rows);
      if (!batchError) {
        for (const row of batch) {
          importedPerMessage.set(
            row.__messageId,
            (importedPerMessage.get(row.__messageId) || 0) + 1,
          );
        }
        jobsImported += batch.length;
        return;
      }
      console.warn(`[gmail-scan] Batch insert failed (${batchError.message}); retrying one by one`);
      for (const { __messageId, ...row } of batch) {
        const { error: singleError } = await admin.from("jobs").insert(row);
        if (singleError) {
          console.error(`[gmail-scan] Insert failed for "${row.title}":`, singleError.message);
          continue;
        }
        importedPerMessage.set(__messageId, (importedPerMessage.get(__messageId) || 0) + 1);
        jobsImported++;
      }
    };

    for (const messageId of pending) {
      const message = await getMessage(accessToken, messageId);
      if (!message) continue;

      const { jobs, parser } = parseJobEmail({
        from: message.from,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });

      jobsFound += jobs.length;
      for (const job of jobs) {
        if (!job.title || !job.company) continue;

        const link = urlKey(job.apply_url);
        const identity = identityKey(job.title, job.company);
        if ((link && existing.urls.has(link)) || existing.identities.has(identity)) {
          jobsSkipped++;
          continue;
        }
        // Track immediately so the same role repeated across digests is
        // imported once.
        if (link) existing.urls.add(link);
        existing.identities.add(identity);

        if (dryRun) {
          importedPerMessage.set(messageId, (importedPerMessage.get(messageId) || 0) + 1);
          jobsImported++;
          continue;
        }

        pendingInserts.push({
          __messageId: messageId,
          user_id: user.id,
          title: job.title,
          company: job.company,
          location: job.location,
          country: job.country,
          is_local: job.is_qatar,
          apply_url: job.apply_url,
          source_url: job.apply_url,
          source_platform: `email:${job.source_platform === "email" ? senderDomain(message.from) : job.source_platform}`,
          description: job.snippet || (job.experience ? `Experience: ${job.experience}` : ""),
          raw_data: {
            source: "gmail",
            parser,
            gmail_message_id: messageId,
            sender: message.from,
            subject: message.subject,
            posted_hint: job.posted_hint,
            flags: computeJobFlags({
              title: job.title,
              company: job.company,
              description: job.experience ? `Experience: ${job.experience}` : '',
              url: job.apply_url,
            }),
          },
        });
        if (pendingInserts.length >= 50) await flushInserts();
      }

      // Flush before recording the message so jobs_imported is accurate.
      if (!dryRun) await flushInserts();
      const importedFromMessage = importedPerMessage.get(messageId) || 0;
      results.push({
        message_id: messageId,
        sender: message.from,
        subject: message.subject,
        parser,
        jobs_found: jobs.length,
        jobs_imported: importedFromMessage,
      });

      if (!dryRun) {
        await admin.from("gmail_scanned_messages").insert({
          user_id: user.id,
          message_id: messageId,
          sender: message.from,
          subject: message.subject,
          parser,
          jobs_found: jobs.length,
          jobs_imported: importedFromMessage,
        });
      }
    }

    if (!dryRun) {
      // jobs_imported on the connection is a running total: each run adds to
      // it, so the Settings card keeps showing everything the mailbox has
      // contributed rather than only the latest batch.
      const { data: current } = await admin
        .from("gmail_connections")
        .select("jobs_imported")
        .eq("user_id", user.id)
        .maybeSingle();
      const totalImported = Number(current?.jobs_imported || 0) + jobsImported;
      await admin
        .from("gmail_connections")
        .update({
          last_scanned_at: new Date().toISOString(),
          last_scan_status: "ok",
          last_scan_message: pending.length === 0
            ? "All caught up — no new job alerts since the last scan"
            : `Imported ${jobsImported} job(s) from ${pending.length} email(s)`,
          jobs_imported: totalImported,
          updated_at: new Date().toISOString(),
        })
        .eq("user_id", user.id);
    }

    console.log(
      `[gmail-scan] scanned=${pending.length} found=${jobsFound} imported=${jobsImported} skipped=${jobsSkipped}`,
    );

    return json({
      success: true,
      dry_run: dryRun,
      messages_scanned: pending.length,
      messages_already_seen: messageIds.length - pending.length,
      jobs_found: jobsFound,
      jobs_imported: jobsImported,
      jobs_skipped: jobsSkipped,
      results,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[gmail-scan] Failure:", message);
    return json({ error: message }, 500);
  }
});
