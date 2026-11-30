/**
 * Supabase Auth returns OAuth results in the URL hash
 * (#access_token=...&provider_token=...&provider_refresh_token=...) and the
 * supabase-js client consumes (and clears) that hash while it initialises.
 *
 * This module is imported first in main.tsx so it runs before the Supabase
 * client is created, which lets the Gmail card read the provider tokens that
 * prove Google granted the Gmail scope.
 */
export interface OAuthRedirectParams {
  error: string | null;
  errorCode: string | null;
  errorDescription: string | null;
  providerToken: string | null;
  providerRefreshToken: string | null;
}

const EMPTY: OAuthRedirectParams = {
  error: null,
  errorCode: null,
  errorDescription: null,
  providerToken: null,
  providerRefreshToken: null,
};

function readRedirectParams(): OAuthRedirectParams {
  if (typeof window === 'undefined') return EMPTY;
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const query = new URLSearchParams(window.location.search);
  const pick = (key: string) => hash.get(key) || query.get(key);
  return {
    error: pick('error'),
    errorCode: pick('error_code'),
    errorDescription: pick('error_description'),
    providerToken: pick('provider_token'),
    providerRefreshToken: pick('provider_refresh_token'),
  };
}

/** Snapshot of the redirect parameters, captured at page load. */
export const oauthRedirect: OAuthRedirectParams = readRedirectParams();

/** True when the page was reached from an OAuth redirect worth handling. */
export const hasOAuthRedirect = Boolean(
  oauthRedirect.error ||
    oauthRedirect.providerToken ||
    oauthRedirect.providerRefreshToken,
);
