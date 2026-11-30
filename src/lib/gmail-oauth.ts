import { supabase } from '@/integrations/supabase/client';

/** Read-only Gmail access — the scanner never sends, edits or deletes mail. */
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

/** Where Supabase Auth sends the browser back after Google consent. */
export const GMAIL_REDIRECT_PATH = '/settings';

/** Session flags used to break out of OAuth retry loops. */
export const GOOGLE_IDENTITY_FLAG = 'findmeajob:gmail-google-identity';
export const REAUTH_ATTEMPT_FLAG = 'findmeajob:gmail-reauth-attempt';

export function gmailRedirectUrl(): string {
  return `${window.location.origin}${GMAIL_REDIRECT_PATH}`;
}

/** Google parameters that force a refresh token to be issued. */
const consentParams = {
  access_type: 'offline',
  prompt: 'consent',
} as const;

export interface StartGmailAuthResult {
  url?: string;
  error?: string;
  code?: string;
}

function authErrorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Link a Google account to the signed-in FindMeAJob account.
 *
 * Supabase runs the Google consent screen on its own registered callback
 * (https://<project>.supabase.co/auth/v1/callback) and then redirects back to
 * /settings with provider_token and provider_refresh_token in the URL hash.
 */
export async function startGmailLink(): Promise<StartGmailAuthResult> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Please sign in again to connect Gmail.' };

  // Remember whether Google is already linked to THIS user. If it is, an
  // "identity already exists" response is harmless and we may re-authorise
  // with a normal sign-in. If it is not, the Google account belongs to
  // somebody else and we must never switch accounts.
  const { data: identities } = await supabase.auth.getUserIdentities();
  const alreadyLinked = Boolean(
    identities?.identities?.some((identity) => identity.provider === 'google'),
  );
  window.sessionStorage.setItem(GOOGLE_IDENTITY_FLAG, alreadyLinked ? '1' : '0');
  window.sessionStorage.removeItem(REAUTH_ATTEMPT_FLAG);

  const { data, error } = await supabase.auth.linkIdentity({
    provider: 'google',
    options: {
      scopes: GMAIL_SCOPE,
      redirectTo: gmailRedirectUrl(),
      queryParams: consentParams,
      skipBrowserRedirect: true,
    },
  });

  if (error || !data?.url) {
    return { error: error?.message || 'Could not start Google sign-in.', code: authErrorCode(error) };
  }
  return { url: data.url };
}

/**
 * Re-authorise an already-linked Google identity. Used only when Supabase
 * reports identity_already_exists for a Google account that is linked to the
 * current user — a normal OAuth sign-in then returns a fresh provider token.
 */
export async function startGmailReauthorize(): Promise<StartGmailAuthResult> {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      scopes: GMAIL_SCOPE,
      redirectTo: gmailRedirectUrl(),
      queryParams: consentParams,
      skipBrowserRedirect: true,
    },
  });
  if (error || !data?.url) {
    return { error: error?.message || 'Could not start Google sign-in.', code: authErrorCode(error) };
  }
  return { url: data.url };
}

/** Best-effort removal of the Google identity so a later reconnect is clean. */
export async function unlinkGoogleIdentity(): Promise<void> {
  try {
    const { data } = await supabase.auth.getUserIdentities();
    const googleIdentity = data?.identities?.find((identity) => identity.provider === 'google');
    if (!googleIdentity) return;
    await supabase.auth.unlinkIdentity(googleIdentity);
  } catch (error) {
    // Unlinking is a cleanup step; the grant is already revoked server-side.
    console.warn('[gmail] Could not unlink Google identity', error);
  }
}

/** Turn OAuth error codes/messages into something a person can act on. */
export function describeGmailAuthError(message?: string | null, code?: string | null): string {
  const text = `${code || ''} ${message || ''}`.toLowerCase();
  if (text.includes('manual_linking') || text.includes('manual linking')) {
    return 'Google linking is disabled for this project. Turn on "Allow manual linking" in Supabase → Authentication → Sign In / Providers.';
  }
  if (text.includes('identity_already_exists') || text.includes('already linked')) {
    return 'That Google account is already linked to a different FindMeAJob account. Sign in with that account, or connect a different Google account.';
  }
  if (text.includes('access_denied')) {
    return 'Google access was not granted. Connect again and keep the Gmail (read-only) permission ticked.';
  }
  if (text.includes('invalid_scope')) {
    return 'Google rejected the Gmail permission request. Check that the Gmail API is enabled for the OAuth client.';
  }
  if (text.includes('redirect_uri_mismatch')) {
    return 'Google does not recognise the redirect URL. Add it to the OAuth client in Google Cloud Console.';
  }
  if (text.includes('provider is not enabled')) {
    return 'Google sign-in is not enabled for this project in Supabase.';
  }
  if (text.includes('email_not_confirmed')) {
    return 'Please confirm your email address before connecting Gmail.';
  }
  return message || 'Google sign-in failed. Please try again.';
}
