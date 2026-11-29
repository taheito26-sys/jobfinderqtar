/**
 * Minimal Firecrawl helper for sources that sit behind Cloudflare/AWS WAF.
 *
 * Direct fetches from Supabase's egress IPs get "Just a moment..." challenges
 * (Qatar Living) or 403s (Tanqeeb). Firecrawl's stealth proxy renders the page
 * and returns real HTML, which the board parsers can handle unchanged.
 *
 * Costs one Firecrawl credit per call, so callers must only use it after a
 * direct fetch has been blocked.
 */

export interface FirecrawlHtmlOptions {
  waitFor?: number;
  stealth?: boolean;
  actions?: Array<Record<string, unknown>>;
}

export async function firecrawlHtml(url: string, opts: FirecrawlHtmlOptions = {}): Promise<string> {
  const apiKey = Deno.env.get('FIRECRAWL_API_KEY');
  if (!apiKey) {
    console.warn('[Firecrawl] FIRECRAWL_API_KEY is not configured; cannot bypass the WAF');
    return '';
  }

  try {
    const resp = await fetch('https://api.firecrawl.dev/v1/scrape', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        formats: ['html'],
        onlyMainContent: false,
        ...(opts.stealth === false ? {} : { proxy: 'stealth' }),
        ...(opts.waitFor ? { waitFor: opts.waitFor } : {}),
        ...(opts.actions ? { actions: opts.actions } : {}),
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      console.warn(`[Firecrawl] HTTP ${resp.status} for ${url}: ${data?.error || 'unknown error'}`);
      return '';
    }
    return String(data?.data?.html || '');
  } catch (err: any) {
    console.warn(`[Firecrawl] Fetch failed for ${url}: ${err?.message || err}`);
    return '';
  }
}

export function isBotChallenge(status: number, html: string): boolean {
  if (status === 403 || status === 503) return true;
  const head = html.slice(0, 5000);
  return /just a moment|security verification|cf-challenge|attention required|enable javascript and cookies/i.test(head);
}
