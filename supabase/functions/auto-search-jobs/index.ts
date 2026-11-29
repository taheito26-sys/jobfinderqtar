import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { computeJobFlags } from '../_shared/job-flags.ts';
import { recordLedgerSync } from '../_shared/hardline-ledger.ts';
import { canonicalJobUrl, jobFingerprintKey } from '../_shared/job-fingerprint.ts';
import { normalizeJobDates } from '../_shared/date-normalizer.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

type SourceRunState = {
  search_status: 'idle' | 'queued' | 'searching' | 'success' | 'error';
  search_progress: number;
  search_message: string | null;
  search_error: string | null;
  search_summary: string | null;
  search_breakdown: Record<string, unknown> | null;
  last_error?: string | null;
  search_updated_at: string;
};

async function setSourceRunState(
  supabaseAdmin: any,
  sourceId: string,
  config: Record<string, any>,
  patch: Partial<SourceRunState>
) {
  const nextConfig = {
    ...config,
    ...patch,
  };
  await supabaseAdmin
    .from('job_sources')
    .update({ config: nextConfig })
    .eq('id', sourceId);
  return nextConfig;
}

function buildLinkedInSearchState(data: Record<string, any>) {
  const discoveryCount = Number(data?.discovery_count || 0);
  const stagedCount = Number(data?.new_stage_count || 0);
  const enrichmentCount = Number(data?.enrichment_count || 0);

  return {
    search_summary: `LinkedIn: ${discoveryCount} discovered · ${stagedCount} staged · ${enrichmentCount} enriched`,
    search_breakdown: {
      source: 'LinkedIn',
      discovered: discoveryCount,
      inserted: stagedCount,
      enriched: enrichmentCount,
      titles: [],
    },
  };
}

function buildGenericSearchState(sourceName: string, discovered: number, inserted: number, titles: string[]) {
  return {
    search_summary: `${sourceName}: ${discovered} discovered · ${inserted} inserted`,
    search_breakdown: {
      source: sourceName,
      discovered,
      inserted,
      titles,
    },
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({} as Record<string, unknown>));
    const runMode = body?.mode === 'manual' ? 'manual' : 'scheduled';
    const requestedUserId = typeof body?.user_id === 'string' ? body.user_id : null;

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    // Get all users with desired_titles set
    const { data: profiles, error: profilesError } = await supabaseAdmin
      .from('profiles_v2')
      .select('user_id, desired_titles, headline, location, country, remote_preference, desired_salary_min')
      .not('desired_titles', 'eq', '[]');

    if (profilesError) throw profilesError;
    if (!profiles || profiles.length === 0) {
      return new Response(JSON.stringify({ message: 'No profiles to process', jobs_found: 0 }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const userIds = [...new Set(profiles.map((profile) => profile.user_id))];
    const { data: preferences } = await supabaseAdmin
      .from('user_preferences')
      .select('user_id, key, value')
      .in('user_id', userIds);
    const { data: skillsRows } = await supabaseAdmin
      .from('profile_skills')
      .select('user_id, skill_name')
      .in('user_id', userIds);

    const preferenceMap = new Map<string, Record<string, string>>();
    (preferences || []).forEach((p) => {
      const existing = preferenceMap.get(p.user_id) ?? {};
      existing[p.key] = p.value;
      preferenceMap.set(p.user_id, existing);
    });

    const skillsMap = new Map<string, string[]>();
    (skillsRows || []).forEach((row: any) => {
      const list = skillsMap.get(row.user_id) || [];
      const skill = String(row.skill_name || '').trim();
      if (skill) list.push(skill);
      skillsMap.set(row.user_id, list);
    });

    let totalDiscoveredJobs = 0;
    let totalInsertedJobs = 0;
    const sourceBreakdown: Record<string, { discovered: number; inserted: number; titles: string[] }> = {};

    // --- Part 1: Process LinkedIn Specific Sources (from previous Turn) ---
    const { data: linkedinSources } = await supabaseAdmin
      .from('job_sources')
      .select('*')
      .eq('enabled', true)
      .or('source_name.ilike.%linkedin%,source_type.ilike.%linkedin%');

    const sourcesByUser = new Map<string, any[]>();
    (linkedinSources || []).forEach(s => {
      const list = sourcesByUser.get(s.user_id) || [];
      list.push(s);
      sourcesByUser.set(s.user_id, list);
    });

    for (const userId of userIds) {
      const sources = sourcesByUser.get(userId) || [];
      for (const source of sources) {
        try {
          const baseConfig = (source.config as Record<string, any>) || {};
          const queuedAt = new Date().toISOString();
          await setSourceRunState(supabaseAdmin, source.id, baseConfig, {
            search_status: 'searching',
            search_progress: 10,
            search_message: `Queued for ${source.source_name}`,
            search_error: null,
            search_summary: null,
            search_breakdown: null,
            last_error: null,
            search_updated_at: queuedAt,
          });

          const pipelineRes = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/linkedin-sync-pipeline`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ user_id: userId, source_id: source.id, run_mode: 'scheduled' })
          });
          if (pipelineRes.ok) {
            const data = await pipelineRes.json();
            totalInsertedJobs += (data.new_stage_count || 0);
            await setSourceRunState(supabaseAdmin, source.id, baseConfig, {
              search_status: 'success',
              search_progress: 100,
              search_message: `Found ${data.new_stage_count || 0} new jobs`,
              search_error: null,
              ...buildLinkedInSearchState(data),
              last_error: null,
              search_updated_at: new Date().toISOString(),
            });
          } else {
            const message = `LinkedIn pipeline returned HTTP ${pipelineRes.status}`;
            await setSourceRunState(supabaseAdmin, source.id, baseConfig, {
              search_status: 'error',
              search_progress: 100,
              search_message: message,
              search_error: message,
              search_summary: null,
              search_breakdown: null,
              last_error: message,
              search_updated_at: new Date().toISOString(),
            });
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          await setSourceRunState(supabaseAdmin, source.id, (source.config as Record<string, any>) || {}, {
            search_status: 'error',
            search_progress: 100,
            search_message: message,
            search_error: message,
            search_summary: null,
            search_breakdown: null,
            last_error: message,
            search_updated_at: new Date().toISOString(),
          });
          console.error(`LinkedIn pipeline failed for source ${source.id}:`, message);
        }
      }
    }

    // --- Part 1b: Process generic scraper/RSS sources ---
    const { data: scraperSources } = await supabaseAdmin
      .from('job_sources')
      .select('*')
      .eq('enabled', true)
      .in('source_type', ['scraper', 'rss'])
      .not('source_name', 'ilike', '%linkedin%');

    const scraperSourcesByUser = new Map<string, any[]>();
    (scraperSources || []).forEach((s) => {
      const list = scraperSourcesByUser.get(s.user_id) || [];
      list.push(s);
      scraperSourcesByUser.set(s.user_id, list);
    });

    for (const userId of userIds) {
      const sources = scraperSourcesByUser.get(userId) || [];
      for (const source of sources) {
        const config = (source.config as any) || {};
        const baseUrl = config.base_url || '';
        const startedAt = new Date().toISOString();
        await setSourceRunState(supabaseAdmin, source.id, config, {
          search_status: 'searching',
          search_progress: 10,
          search_message: `Fetching ${source.source_name}`,
          search_error: null,
          search_summary: null,
          search_breakdown: null,
          last_error: null,
          search_updated_at: startedAt,
        });
        if (!baseUrl) {
          await setSourceRunState(supabaseAdmin, source.id, config, {
            search_status: 'error',
            search_progress: 100,
            search_message: 'No base URL configured for this source.',
            search_error: 'No base URL configured for this source.',
            search_summary: null,
            search_breakdown: null,
            last_error: 'No base URL configured for this source.',
            search_updated_at: new Date().toISOString(),
          });
          continue;
        }

        try {
          await setSourceRunState(supabaseAdmin, source.id, config, {
            search_status: 'searching',
            search_progress: 25,
            search_message: `Scraping ${source.source_name}`,
            search_error: null,
            search_summary: null,
            search_breakdown: null,
            last_error: null,
            search_updated_at: new Date().toISOString(),
          });
          const scrapeRes = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/scrape-job-url`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ user_id: userId, url: baseUrl }),
          });

          const scrapeData = await scrapeRes.json().catch(() => ({}));
          if (!scrapeRes.ok || scrapeData?.error) {
            const message = scrapeData?.message || scrapeData?.error || `Scrape failed with HTTP ${scrapeRes.status}`;
            await setSourceRunState(supabaseAdmin, source.id, config, {
              search_status: 'error',
              search_progress: 100,
              search_message: message,
              search_error: message,
              search_summary: null,
              search_breakdown: null,
              last_error: message,
              search_updated_at: new Date().toISOString(),
            });
            console.warn(`Generic scrape failed for source ${source.source_name}:`, message);
            continue;
          }

          const rawJobs = Array.isArray(scrapeData?.jobs)
            ? scrapeData.jobs
            : scrapeData?.job
              ? [scrapeData.job]
              : [];

          if (rawJobs.length === 0) {
            const message = 'No jobs extracted from the configured base URL. Use a search/listing page URL if the homepage is empty.';
            await setSourceRunState(supabaseAdmin, source.id, config, {
              search_status: 'error',
              search_progress: 100,
              search_message: message,
              search_error: message,
              search_summary: null,
              search_breakdown: null,
              last_error: message,
              search_updated_at: new Date().toISOString(),
            });
            console.warn(`Generic scrape returned no jobs for source ${source.source_name}`);
            continue;
          }

          const normalizedJobs = rawJobs.map((job: any) => ({
            ...job,
            source_created_at: job.source_created_at || null,
          }));

          try {
            await recordLedgerSync(supabaseAdmin as any, userId, source.source_name, source.source_type, normalizedJobs, {
              baseUrl,
              configJson: { source: source.source_name, url: baseUrl },
              normalizationStatus: 'incomplete',
              runMode: 'collect',
            });
          } catch (ledgerErr) {
            console.warn(`Ledger sync failed for generic source ${source.source_name}:`, ledgerErr);
          }

          const { data: existingJobs } = await supabaseAdmin
            .from('jobs')
            .select('id, title, company, location, apply_url, source_url')
            .eq('user_id', userId);

          // Cross-source dedupe: same vacancy may already exist from another
          // board, so compare canonical URLs and fingerprints, not just the
          // source-local URL/title/company string.
          const existingUrls = new Set(
            (existingJobs || []).map((j: any) => canonicalJobUrl(j.apply_url || j.source_url)).filter(Boolean)
          );
          const existingFingerprints = new Set(
            (existingJobs || []).map((j: any) => jobFingerprintKey(j)).filter(Boolean)
          );

          let inserted = 0;
          await setSourceRunState(supabaseAdmin, source.id, config, {
            search_status: 'searching',
            search_progress: 75,
            search_message: `Saving ${normalizedJobs.length} jobs from ${source.source_name}`,
            search_error: null,
            search_summary: null,
            search_breakdown: null,
            last_error: null,
            search_updated_at: new Date().toISOString(),
          });
          for (const job of normalizedJobs) {
            const applyUrl = job.apply_url || baseUrl;
            const url = canonicalJobUrl(applyUrl);
            const fingerprint = jobFingerprintKey({
              title: job.title,
              company: job.company,
              location: job.location,
              apply_url: applyUrl,
            });
            if (url && existingUrls.has(url)) continue;
            if (fingerprint && existingFingerprints.has(fingerprint)) continue;
            const dates = normalizeJobDates({ source_created_at: job.source_created_at });

            const { error: insErr } = await supabaseAdmin.from('jobs').insert({
              user_id: userId,
              source_id: source.id,
              source_platform: source.source_type,
              external_id: (job as any).external_id || (job as any).source_job_id || null,
              title: job.title || 'Untitled Job',
              company: job.company || 'Unknown Company',
              location: job.location || null,
              remote_type: job.remote_type || 'unknown',
              employment_type: job.employment_type || 'full-time',
              seniority_level: job.seniority_level || null,
              description: job.description || null,
              apply_url: applyUrl,
              source_url: baseUrl,
              posted_at: dates.posted_at,
              source_created_at: dates.posted_at,
              normalized: false,
              raw_data: { ...job, fingerprint },
            });

            if (insErr) {
              console.error(`Generic insert failed for ${source.source_name}:`, insErr.message);
              continue;
            }

            if (url) existingUrls.add(url);
            if (fingerprint) existingFingerprints.add(fingerprint);
            inserted++;
            totalInsertedJobs++;
          }

          await supabaseAdmin
            .from('job_sources')
            .update({
              config: {
                ...config,
                last_error: null,
                search_status: 'success',
                search_progress: 100,
                search_message: `Completed with ${inserted} new jobs`,
                search_error: null,
                ...buildGenericSearchState(source.source_name, normalizedJobs.length, inserted, normalizedJobs.slice(0, 5).map((job: any) => String(job.title || '').trim()).filter(Boolean)),
                search_updated_at: new Date().toISOString(),
              },
            })
            .eq('id', source.id);

          if (inserted > 0) {
            console.log(`Generic source ${source.source_name}: inserted ${inserted} jobs`);
          }
        } catch (err: any) {
          const message = err instanceof Error ? err.message : String(err);
          await setSourceRunState(supabaseAdmin, source.id, config, {
            search_status: 'error',
            search_progress: 100,
            search_message: message,
            search_error: message,
            search_summary: null,
            search_breakdown: null,
            last_error: message,
            search_updated_at: new Date().toISOString(),
          });
          console.error(`Error scraping generic source ${source.source_name}:`, message);
        }
      }
    }

    // --- Part 2: Multi-source Profile-driven Auto-Discovery ---
    // Searches LinkedIn + Indeed + Bayt.com + GulfTalent in parallel for each
    // desired job title from the user's profile.
    const { searchAllSources } = await import("../_shared/multi-source-search.ts");

    const profilesToProcess = runMode === 'manual' && requestedUserId
      ? profiles.filter((profile) => profile.user_id === requestedUserId)
      : profiles;

    for (const profile of profilesToProcess) {
      const userPrefs = preferenceMap.get(profile.user_id) ?? {};
      if (userPrefs.auto_search_enabled !== 'true') continue;

      const titles = (profile.desired_titles as string[]) || [];
      const profileContext = {
        desiredTitles: titles.map((title) => String(title || '').trim()).filter(Boolean),
        headline: String(profile.headline || '').trim(),
        location: String(profile.location || '').trim(),
        country: String(profile.country || '').trim(),
        remotePreference: String(profile.remote_preference || '').trim(),
        skills: skillsMap.get(profile.user_id) || [],
        salaryFloor: Number(profile.desired_salary_min || 0),
      };
      // Use the broader country first so auto-search does not get trapped
      // by overly specific city-level locations like "Doha, Qatar".
      const profileLocation = profile.country || profile.location || 'Qatar';
      const maxTitles = titles.length;

      for (const title of titles.slice(0, maxTitles)) {
        console.log(`[auto-search] Multi-source discovery: "${title}" in "${profileLocation}"`);

        try {
          const searchResult = await searchAllSources({
            keywords: title,
            location: profileLocation,
            limit: runMode === 'manual' ? 10 : 20,
            perSourceLimit: runMode === 'manual' ? 5 : 10,
            sources: runMode === 'manual'
              ? { linkedin: true, indeed: false, bayt: false, gulftalent: false }
              : undefined,
            profile: profileContext,
          });

          if (!searchResult.jobs || searchResult.jobs.length === 0) {
            console.warn(`[auto-search] No jobs found for "${title}" from any source.`);
            continue;
          }

          totalDiscoveredJobs += searchResult.jobs.length;

          for (const [sourceName, count] of Object.entries(searchResult.counts)) {
            const bucket = sourceBreakdown[sourceName] ?? { discovered: 0, inserted: 0, titles: [] };
            bucket.discovered += Number(count) || 0;
            if (!bucket.titles.includes(title)) bucket.titles.push(title);
            sourceBreakdown[sourceName] = bucket;
          }

          console.log(`[auto-search] "${title}" → ${searchResult.total} jobs from [${searchResult.sources_with_results.join(', ')}]`);

          // Record in ledger
          try {
            await recordLedgerSync(supabaseAdmin as any, profile.user_id, 'auto-search-jobs', 'scheduled-search', searchResult.jobs, {
              baseUrl: 'multi-source',
              configJson: { title, location: profileLocation, counts: searchResult.counts },
              normalizationStatus: 'incomplete',
              runMode: 'collect',
            });
          } catch (e) {
            console.warn(`[auto-search] Ledger sync failed for "${title}":`, e);
          }

          // Load the user's existing jobs once so cross-source duplicates can
          // be recognised by fingerprint without a query per result.
          const { data: existingUserJobs } = await supabaseAdmin
            .from('jobs')
            .select('title, company, location, apply_url, source_url')
            .eq('user_id', profile.user_id);
          const existingUrls = new Set(
            (existingUserJobs || []).map((j: any) => canonicalJobUrl(j.apply_url || j.source_url)).filter(Boolean)
          );
          const existingFingerprints = new Set(
            (existingUserJobs || []).map((j: any) => jobFingerprintKey(j)).filter(Boolean)
          );

          for (const job of searchResult.jobs) {
            try {
              const jobUrl = canonicalJobUrl(job.apply_url || job.source_url);
              const jobFingerprint = jobFingerprintKey(job);
              if (jobUrl && existingUrls.has(jobUrl)) continue;
              if (jobFingerprint && existingFingerprints.has(jobFingerprint)) continue;

              // Dedup check: for LinkedIn jobs check linkedin_job_id;
              // for others, check apply_url or external_id
              let existing: any = null;

              if (job.linkedin_job_id) {
                const { data } = await supabaseAdmin
                  .from('jobs')
                  .select('id')
                  .eq('user_id', profile.user_id)
                  .eq('linkedin_job_id', job.linkedin_job_id)
                  .maybeSingle();
                existing = data;
              } else if (job.apply_url) {
                // For non-LinkedIn sources dedup by apply_url (stripped of tracking)
                const cleanApplyUrl = job.apply_url.split('?')[0];
                const { data } = await supabaseAdmin
                  .from('jobs')
                  .select('id')
                  .eq('user_id', profile.user_id)
                  .ilike('apply_url', `${cleanApplyUrl}%`)
                  .maybeSingle();
                existing = data;
              }

              if (existing) continue;

              // Insert new job
              const { data: newJob, error: insErr } = await supabaseAdmin.from('jobs').insert({
                user_id: profile.user_id,
                linkedin_job_id: job.linkedin_job_id || null,
                external_id: job.external_id || null,
                source_platform: job.source_platform,
                title: job.title,
                company: job.company,
                location: job.location,
                remote_type: job.remote_type || 'unknown',
                employment_type: job.employment_type || 'full-time',
                seniority_level: job.seniority_level || null,
                description: job.description || null,
                apply_url: job.apply_url,
                source_url: job.source_url || job.apply_url,
                salary_min: job.salary_min ?? null,
                salary_max: job.salary_max ?? null,
                salary_currency: job.salary_currency ?? null,
                posted_at: job.source_created_at || null,
                source_created_at: job.source_created_at || null,
                raw_data: {
                  ...(job.raw_data || {}),
                  fingerprint: jobFingerprint,
                  flags: computeJobFlags({
                    title: job.title,
                    company: job.company,
                    description: job.description,
                    url: job.apply_url || job.source_url,
                  }),
                },
              }).select('id').single();

              if (insErr) {
                console.error(`[auto-search] Insert failed for "${job.title}":`, insErr.message);
                continue;
              }

              if (jobUrl) existingUrls.add(jobUrl);
              if (jobFingerprint) existingFingerprints.add(jobFingerprint);

              // Create notification
              if (userPrefs.auto_notify_new !== 'false') {
                await supabaseAdmin.from('notifications').insert({
                  user_id: profile.user_id,
                  title: 'New job found!',
                  message: `${job.title} at ${job.company} (${job.source_platform})`,
                  type: 'new_job',
                  entity_id: newJob.id,
                });
              }

              totalInsertedJobs++;
              const sourceName = String(job.source_platform || 'unknown');
              const bucket = sourceBreakdown[sourceName] ?? { discovered: 0, inserted: 0, titles: [] };
              bucket.inserted += 1;
              sourceBreakdown[sourceName] = bucket;
            } catch (jobErr: any) {
              console.error(`[auto-search] Error saving job "${job.title}":`, jobErr.message);
            }
          }
        } catch (err: any) {
          console.error(`[auto-search] Error in discovery loop for "${title}":`, err.message);
        }
      }
    }

    return new Response(JSON.stringify({
      success: true,
      jobs_found: totalDiscoveredJobs,
      jobs_inserted: totalInsertedJobs,
      source_breakdown: sourceBreakdown,
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error: any) {
    console.error('Auto-search error:', error);
    return new Response(JSON.stringify({ error: error.message || 'Auto-search failed' }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
