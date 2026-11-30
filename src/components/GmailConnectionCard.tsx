import { useCallback, useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { getFunctionErrorDetails } from '@/lib/function-error';
import { Mail, Loader2, CheckCircle2, RefreshCw, Unplug, AlertTriangle } from 'lucide-react';
import { hasOAuthRedirect, oauthRedirect } from '@/lib/oauth-hash';
import {
  GOOGLE_IDENTITY_FLAG,
  GMAIL_REDIRECT_PATH,
  REAUTH_ATTEMPT_FLAG,
  describeGmailAuthError,
  startGmailLink,
  startGmailReauthorize,
  unlinkGoogleIdentity,
} from '@/lib/gmail-oauth';

interface GmailConnection {
  email_address: string;
  last_scanned_at: string | null;
  last_scan_status: 'pending' | 'ok' | 'error';
  last_scan_message: string;
  jobs_imported: number;
  connected_at: string;
}

interface ScanResult {
  jobs_imported: number;
  messages_scanned: number;
  messages_already_seen?: number;
  jobs_found: number;
  jobs_skipped: number;
}

type Phase = 'idle' | 'connecting' | 'finishing' | 'scanning';

/**
 * Scan window for the automatic first scan and "Scan now".
 * NaukriGulf digests are read first, so the 100-email budget goes to the
 * richest source; later scans pick up where this one stopped (already-read
 * messages are skipped server-side).
 */
const SCAN_BODY = { days: 90, limit: 100 };

/** Remove the OAuth payload from the address bar once it has been used. */
function cleanRedirectUrl() {
  if (window.location.hash || window.location.search) {
    window.history.replaceState({}, '', GMAIL_REDIRECT_PATH);
  }
}

function scanSummary(data: ScanResult): string {
  return (
    `Scanned ${data.messages_scanned} email(s) · ${data.jobs_found} found · ` +
    `${data.jobs_skipped} already tracked`
  );
}

const GmailConnectionCard = () => {
  const { toast } = useToast();
  const [connection, setConnection] = useState<GmailConnection | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [actionError, setActionError] = useState<string | null>(null);
  const redirectHandled = useRef(false);

  const loadStatus = useCallback(async () => {
    const { data, error } = await supabase.functions.invoke('gmail-oauth', {
      body: { action: 'status' },
    });
    if (error) {
      const details = await getFunctionErrorDetails(error);
      setLoadError(details.message);
    } else {
      setLoadError(null);
      setConnection(data?.success ? data.connection : null);
    }
    setLoading(false);
  }, []);

  const runScan = useCallback(async () => {
    setPhase('scanning');
    const { data, error } = await supabase.functions.invoke('gmail-scan-jobs', {
      body: SCAN_BODY,
    });
    setPhase('idle');
    if (error || data?.error) {
      const details = await getFunctionErrorDetails(error);
      const message = data?.detail || data?.error || details.message;
      setActionError(message);
      toast({ title: 'Scan failed', description: message, variant: 'destructive' });
      void loadStatus();
      return;
    }
    setActionError(null);
    if (data.messages_scanned === 0) {
      toast({
        title: 'You are all caught up',
        description: `${data.messages_already_seen ?? 0} alert email(s) already scanned — no new jobs since the last check.`,
      });
    } else {
      toast({
        title: `Imported ${data.jobs_imported} job${data.jobs_imported === 1 ? '' : 's'}`,
        description: scanSummary(data),
      });
    }
    void loadStatus();
  }, [loadStatus, toast]);

  /** Finish the Google handshake when Supabase redirects back to /settings. */
  const finishRedirect = useCallback(async () => {
    const { error, errorCode, errorDescription, providerToken, providerRefreshToken } = oauthRedirect;

    if (error || errorCode) {
      const ownIdentity = window.sessionStorage.getItem(GOOGLE_IDENTITY_FLAG) === '1';
      const retried = window.sessionStorage.getItem(REAUTH_ATTEMPT_FLAG) === '1';
      // The Google account is already linked to this user: a normal OAuth
      // sign-in returns a fresh provider token. Only safe when we recorded
      // that the identity belongs to the signed-in user.
      if (errorCode === 'identity_already_exists' && ownIdentity && !retried) {
        window.sessionStorage.setItem(REAUTH_ATTEMPT_FLAG, '1');
        setPhase('connecting');
        const retry = await startGmailReauthorize();
        if (retry.url) {
          window.location.assign(retry.url);
          return;
        }
        setPhase('idle');
      }
      cleanRedirectUrl();
      const message = describeGmailAuthError(errorDescription || error, errorCode);
      setActionError(message);
      toast({ title: 'Could not connect Gmail', description: message, variant: 'destructive' });
      setLoading(false);
      void loadStatus();
      return;
    }

    if (!providerToken && !providerRefreshToken) {
      setLoading(false);
      void loadStatus();
      return;
    }

    setPhase('finishing');
    const { data, error: invokeError } = await supabase.functions.invoke('gmail-oauth', {
      body: { action: 'connect', providerToken, providerRefreshToken },
    });
    cleanRedirectUrl();
    if (invokeError || data?.error) {
      const details = await getFunctionErrorDetails(invokeError);
      const message = data?.detail || details.message || data?.error;
      setPhase('idle');
      setActionError(message);
      toast({ title: 'Could not connect Gmail', description: message, variant: 'destructive' });
      setLoading(false);
      void loadStatus();
      return;
    }

    window.sessionStorage.removeItem(GOOGLE_IDENTITY_FLAG);
    window.sessionStorage.removeItem(REAUTH_ATTEMPT_FLAG);
    setActionError(null);
    setPhase('idle');
    setLoading(false);
    toast({
      title: 'Gmail connected',
      description: `Looking for job alerts in ${data.email_address || 'your inbox'}…`,
    });
    void loadStatus();
    await runScan();
  }, [loadStatus, runScan, toast]);

  useEffect(() => {
    if (redirectHandled.current) return;
    redirectHandled.current = true;
    if (hasOAuthRedirect) {
      void finishRedirect();
      return;
    }
    void loadStatus();
  }, [finishRedirect, loadStatus]);

  const handleConnect = async () => {
    setPhase('connecting');
    setActionError(null);
    const result = await startGmailLink();
    if (!result.url) {
      setPhase('idle');
      const message = describeGmailAuthError(result.error, result.code);
      setActionError(message);
      toast({ title: 'Could not start Google sign-in', description: message, variant: 'destructive' });
      return;
    }
    window.location.assign(result.url);
  };

  const handleDisconnect = async () => {
    setPhase('connecting');
    await supabase.functions.invoke('gmail-oauth', { body: { action: 'disconnect' } });
    // Remove the Google identity too so a later reconnect starts cleanly.
    await unlinkGoogleIdentity();
    setConnection(null);
    setActionError(null);
    setPhase('idle');
    toast({
      title: 'Gmail disconnected',
      description: 'Access was revoked at Google. Imported jobs were kept.',
    });
  };

  const busy = phase !== 'idle';

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Mail className="w-4 h-4" />
          Gmail Job Alerts
          {connection && (
            <Badge variant="secondary" className="ml-1 gap-1">
              <CheckCircle2 className="w-3 h-3" />
              Connected
            </Badge>
          )}
        </CardTitle>
        <CardDescription>
          Scan job-alert emails from NaukriGulf, Indeed, LinkedIn, Bayt and GulfTalent and import
          the roles they list. Read-only access — nothing is sent, changed or deleted.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="w-4 h-4 animate-spin" />
            Checking connection…
          </div>
        ) : phase === 'finishing' ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="w-4 h-4 animate-spin" />
            Saving your Google permission…
          </div>
        ) : connection ? (
          <>
            <div className="text-sm space-y-1">
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">Account</span>
                <span className="font-medium">{connection.email_address || 'Gmail'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Last scan</span>
                <span>
                  {connection.last_scanned_at
                    ? new Date(connection.last_scanned_at).toLocaleString()
                    : 'Never'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Jobs imported</span>
                <span>{connection.jobs_imported ?? 0}</span>
              </div>
              {connection.last_scan_message && (
                <div className="flex justify-between gap-4">
                  <span className="text-muted-foreground">Result</span>
                  <span
                    className={
                      connection.last_scan_status === 'error'
                        ? 'text-destructive text-right'
                        : 'text-right'
                    }
                  >
                    {connection.last_scan_message}
                  </span>
                </div>
              )}
            </div>

            <div className="flex gap-2">
              <Button onClick={runScan} disabled={busy} size="sm">
                {phase === 'scanning' ? (
                  <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Scanning…</>
                ) : (
                  <><RefreshCw className="w-4 h-4 mr-2" />Scan now</>
                )}
              </Button>
              <Button onClick={handleDisconnect} disabled={busy} variant="outline" size="sm">
                <Unplug className="w-4 h-4 mr-2" />
                Disconnect
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              Connect Gmail to pull jobs out of the alert digests you already receive.
              Regional roles outside Qatar are imported but flagged, so Qatar jobs still
              rank first.
            </p>
            <Button onClick={handleConnect} disabled={busy} size="sm">
              {phase === 'connecting' ? (
                <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Opening Google…</>
              ) : (
                <><Mail className="w-4 h-4 mr-2" />Connect Gmail</>
              )}
            </Button>
            <p className="text-xs text-muted-foreground">
              Google asks for read-only Gmail access. The first scan starts automatically
              and reads up to 100 job alerts from the last three months, starting
              with NaukriGulf and Indeed; later scans continue with the older alerts.
            </p>
          </>
        )}

        {(actionError || loadError) && (
          <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <div className="space-y-1">
              <p>{actionError || loadError}</p>
              {loadError && !actionError && (
                <button
                  type="button"
                  className="underline text-xs"
                  onClick={() => {
                    setLoading(true);
                    void loadStatus();
                  }}
                >
                  Try again
                </button>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default GmailConnectionCard;
