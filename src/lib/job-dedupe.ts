/**
 * Duplicate detection for imported jobs.
 *
 * Uses the shared cross-source fingerprint (normalized title + company + city,
 * plus canonical URL) so the same vacancy imported from LinkedIn, GulfTalent
 * or Qatar Living is recognised even when the titles differ in noise words or
 * the company name differs in legal suffixes.
 */

import {
  areLikelyDuplicates,
  canonicalJobUrl,
  jobFingerprintKey,
  normalizeCityForFingerprint,
  normalizeCompanyForFingerprint,
  normalizeTitleForFingerprint,
} from '../../supabase/functions/_shared/job-fingerprint';

export type DedupeCandidate = {
  apply_url?: string | null;
  source_url?: string | null;
  title?: string | null;
  company?: string | null;
  location?: string | null;
};

export type ExistingJob = DedupeCandidate;

/** First comma-separated location segment, lowercased ("Doha, Qatar" -> "doha"). */
export function normalizeLocationKey(location?: string | null): string {
  return String(location || '').toLowerCase().split(',')[0].trim();
}

/**
 * Locations are compatible when they are equal or one contains the other, so
 * "Doha" and "Doha Metropolitan Area" still match. Missing locations fall back
 * to the conservative behaviour and count as a match.
 */
export function locationsMatch(a?: string | null, b?: string | null): boolean {
  const left = normalizeCityForFingerprint(a);
  const right = normalizeCityForFingerprint(b);
  if (!left || !right) return true;
  return left === right || left.includes(right) || right.includes(left);
}

/** True when `job` duplicates any of the existing jobs. */
export function isDuplicateJob(job: DedupeCandidate, existingJobs: ExistingJob[]): boolean {
  const url = canonicalJobUrl(job.apply_url || job.source_url);
  const key = jobFingerprintKey(job);

  return existingJobs.some((existing) => {
    const existingUrl = canonicalJobUrl(existing.apply_url || existing.source_url);
    if (url && existingUrl && url === existingUrl) return true;

    const existingKey = jobFingerprintKey(existing);
    if (key && existingKey && key === existingKey) return true;

    // Fingerprints are empty when title/company are missing; fall back to a
    // direct comparison so jobs without a company still get basic protection.
    if (!key || !existingKey) {
      return (
        normalizeTitleForFingerprint(job.title) === normalizeTitleForFingerprint(existing.title) &&
        normalizeCompanyForFingerprint(job.company) === normalizeCompanyForFingerprint(existing.company) &&
        locationsMatch(job.location, existing.location)
      );
    }

    return areLikelyDuplicates(job, existing);
  });
}

/** Set of fingerprints for an existing job list, for fast batch filtering. */
export function existingJobFingerprints(existingJobs: ExistingJob[]): Set<string> {
  const set = new Set<string>();
  for (const job of existingJobs) {
    const key = jobFingerprintKey(job);
    if (key) set.add(key);
  }
  return set;
}
