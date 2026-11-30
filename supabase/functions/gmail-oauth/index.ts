/**
 * gmail-oauth edge function
 *
 * Manages the Google OAuth grant used to scan job-alert emails.
 *
 * Flow (all steps authenticated with the caller's Supabase JWT):
 *   1. { action: "connect", providerToken, providerRefreshToken }
 *      -> imports the Google grant that Supabase Auth just obtained through
 *         linkIdentity(), verifies it can read Gmail and stores the refresh
 *         token server-side. This is the path the settings UI uses: the app
 *         never talks to Google directly, it goes through Supabase's already
 *         registered Google callback.
 *   2. { action: "authorize", redirectUri }  -> consent URL for a dedicated
 *      Google OAuth client (fallback for projects that register the app URL
 *      as a redirect URI in Google Cloud).
 *   3. { action: "callback", code, redirectUri } -> exchanges the code, stores
 *      the refresh token server-side (same dedicated-client fallback).
 *   4. { action: "status" }     -> connection state for the settings UI
 *   5. { action: "disconnect" } -> revokes at Google and deletes the row
 *
 * The code exchange is deliberately NOT a public redirect endpoint: Google
 * redirects back to the app itself, and the authenticated frontend posts the
 * code here. That keeps the client secret server-side while ensuring the grant
 * can only ever be attached to the user who initiated it.
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import {
  GMAIL_SCOPE,
  exchangeCodeForTokens,
  getProfile,
  getProfileEmail,
  refreshAccessToken,
} from "../_shared/gmail-client.ts";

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

/** Verification failure carrying Google's machine-readable reason. */
class GmailAccessError extends Error {
  constructor(public reason: string, message: string) {
    super(message);
  }
}

/**
 * Prove the token can actually read Gmail (users.getProfile needs a Gmail
 * scope) and learn the mailbox address.
 *
 * Google distinguishes "the API is not enabled for this Cloud project"
 * (accessNotConfigured) from "the grant is bad" (401) — surface the reason so
 * the UI can tell the operator to enable the Gmail API instead of re-consenting.
 */
async function verifyGmailAccess(accessToken: string): Promise<string> {
  if (!accessToken) throw new GmailAccessError("missing_token", "Missing Google access token");
  const profile = await getProfile(accessToken);
  if (profile.ok && profile.emailAddress) return profile.emailAddress;
  throw new GmailAccessError(
    profile.reason || "profile_empty",
    profile.message || "Gmail profile returned no address",
  );
}

/** Turn a verification failure into the JSON the card shows. */
function gmailAccessFailure(err: unknown): Response | null {
  const reason = err instanceof GmailAccessError ? err.reason : "";
  if (reason === "accessNotConfigured" || reason === "SERVICE_DISABLED") {
    return json({
      error: "The Gmail API is switched off for this Google Cloud project",
      code: "gmail_api_disabled",
      detail:
        "Enable Gmail API at https://console.cloud.google.com/apis/library/gmail.googleapis.com for the project that owns the OAuth client, then connect again.",
    }, 400);
  }
  return null;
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

    // Writes to gmail_connections are service-role only.
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "status");

    /** Persist (or replace) the grant for this user. */
    const storeConnection = async (tokens: {
      refresh_token: string;
      access_token: string;
      expires_in?: number;
      scope?: string;
      email_address: string;
    }) => {
      const { error: upsertError } = await admin
        .from("gmail_connections")
        .upsert({
          user_id: user.id,
          email_address: tokens.email_address,
          refresh_token: tokens.refresh_token,
          access_token: tokens.access_token,
          access_token_expires_at: new Date(
            Date.now() + (tokens.expires_in ?? 3600) * 1000,
          ).toISOString(),
          scope: tokens.scope || GMAIL_SCOPE,
          last_scan_status: "pending",
          last_scan_message: "",
          updated_at: new Date().toISOString(),
        }, { onConflict: "user_id" });
      return upsertError;
    };

    // ── 1. Import the grant Supabase Auth obtained via Google ───────────────
    // The frontend reads provider_token / provider_refresh_token from the
    // redirect hash and posts them here. If the hash was already cleaned (or
    // Google only returned the tokens to GoTrue), fall back to the identity
    // GoTrue stored server-side.
    if (action === "connect") {
      let refreshToken = String(body?.providerRefreshToken || "").trim();
      let accessToken = String(body?.providerToken || "").trim();

      if (!refreshToken || !accessToken) {
        const { data: userData } = await admin.auth.admin.getUserById(user.id);
        const googleIdentity = userData?.user?.identities?.find(
          (identity) => identity.provider === "google",
        );
        const identityData = (googleIdentity?.identity_data || {}) as Record<string, string>;
        refreshToken = refreshToken || identityData.provider_refresh_token || "";
        accessToken = accessToken || identityData.provider_token || "";
      }

      if (!refreshToken) {
        return json({
          error: "Google did not return a long-lived token",
          code: "gmail_no_refresh_token",
          detail:
            "Google only issues a refresh token on a fresh consent. Disconnect the app at myaccount.google.com/permissions and connect again.",
        }, 400);
      }

      // Verify the grant can actually read Gmail and learn which mailbox it is.
      let emailAddress = "";
      let scope = GMAIL_SCOPE;
      let expiresIn = 3600;
      try {
        emailAddress = await verifyGmailAccess(accessToken);
      } catch (err) {
        const disabled = gmailAccessFailure(err);
        if (disabled) return disabled;
        console.warn("[gmail-oauth] Access token rejected, refreshing:", String(err));
        const refreshed = await refreshAccessToken(refreshToken).catch((refreshErr) => {
          console.error("[gmail-oauth] Refresh failed:", String(refreshErr));
          return null;
        });
        if (!refreshed) {
          return json({
            error: "Google rejected the Gmail grant",
            code: "gmail_token_invalid",
            detail:
              "The Google account may have revoked access. Disconnect and connect Gmail again.",
          }, 400);
        }
        accessToken = refreshed.access_token;
        scope = refreshed.scope || scope;
        expiresIn = refreshed.expires_in ?? 3600;
        try {
          emailAddress = await verifyGmailAccess(accessToken);
        } catch (refreshErr) {
          const stillDisabled = gmailAccessFailure(refreshErr);
          if (stillDisabled) return stillDisabled;
          emailAddress = "";
        }
        if (!emailAddress) {
          return json({
            error: "Google rejected the Gmail grant",
            code: "gmail_token_invalid",
            detail:
              "The Google account did not grant Gmail access. Disconnect and connect Gmail again, keeping the Gmail permission ticked.",
          }, 400);
        }
      }

      const upsertError = await storeConnection({
        refresh_token: refreshToken,
        access_token: accessToken,
        expires_in: expiresIn,
        scope,
        email_address: emailAddress,
      });
      if (upsertError) {
        console.error("[gmail-oauth] Failed to store connection:", upsertError.message);
        return json({ error: "Could not save the Gmail connection" }, 500);
      }

      console.log(`[gmail-oauth] Connected ${emailAddress} for user ${user.id} (Supabase link)`);
      return json({ success: true, email_address: emailAddress });
    }

    // ── 2. Build the consent URL for a dedicated OAuth client ───────────────
    if (action === "authorize") {
      const clientId = Deno.env.get("GOOGLE_CLIENT_ID");
      if (!clientId) {
        return json({
          error: "Gmail is not configured",
          detail: "GOOGLE_CLIENT_ID is not set on the project.",
        }, 500);
      }

      const redirectUri = String(body?.redirectUri || "");
      if (!redirectUri) return json({ error: "redirectUri is required" }, 400);

      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: GMAIL_SCOPE,
        // offline + consent are both required to be issued a refresh token.
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: "true",
        state: user.id,
      });

      return json({
        success: true,
        url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
      });
    }

    // ── 3. Exchange the code and store the grant ────────────────────────────
    if (action === "callback") {
      const code = String(body?.code || "");
      const redirectUri = String(body?.redirectUri || "");
      if (!code || !redirectUri) {
        return json({ error: "code and redirectUri are required" }, 400);
      }

      const tokens = await exchangeCodeForTokens(code, redirectUri);
      if (!tokens.refresh_token) {
        // Google only returns a refresh token on first consent; re-prompting
        // with prompt=consent forces a new one.
        return json({
          error: "Google did not return a refresh token",
          detail: "Remove the app at myaccount.google.com/permissions and connect again.",
        }, 400);
      }

      const emailAddress = await getProfileEmail(tokens.access_token).catch(() => "");

      const upsertError = await storeConnection({
        refresh_token: tokens.refresh_token,
        access_token: tokens.access_token,
        expires_in: tokens.expires_in,
        scope: tokens.scope,
        email_address: emailAddress,
      });

      if (upsertError) {
        console.error("[gmail-oauth] Failed to store connection:", upsertError.message);
        return json({ error: "Could not save the Gmail connection" }, 500);
      }

      console.log(`[gmail-oauth] Connected ${emailAddress} for user ${user.id}`);
      return json({ success: true, email_address: emailAddress });
    }

    // ── 4. Status for the settings UI ───────────────────────────────────────
    if (action === "status") {
      const { data } = await admin
        .from("gmail_connections")
        .select(
          "email_address, last_scanned_at, last_scan_status, last_scan_message, jobs_imported, connected_at",
        )
        .eq("user_id", user.id)
        .maybeSingle();

      return json({ success: true, connected: !!data, connection: data ?? null });
    }

    // ── 5. Disconnect ───────────────────────────────────────────────────────
    if (action === "disconnect") {
      const { data } = await admin
        .from("gmail_connections")
        .select("refresh_token")
        .eq("user_id", user.id)
        .maybeSingle();

      // Revoke at Google so access ends immediately, not just locally.
      if (data?.refresh_token) {
        await fetch(
          `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(data.refresh_token)}`,
          { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" } },
        ).catch((err) => console.warn("[gmail-oauth] Revoke failed:", err?.message));
      }

      await admin.from("gmail_connections").delete().eq("user_id", user.id);
      return json({ success: true });
    }

    return json({ error: `Unknown action: ${action}` }, 400);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[gmail-oauth] Failure:", message);
    return json({ error: message }, 500);
  }
});
