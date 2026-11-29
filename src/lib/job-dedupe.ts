/**
 * Duplicate detection for imported jobs.
 *
 * A job is a duplicate when it matches an existing job either by exact apply URL
 * or by title + company + compatible location. Title/company alone is too loose:
 * different venues (e.g. Rixos Lusail vs Rixos Doha) can post the same role title,
 * and those are genuinely different jobs.
 */

export type DedupeCandidate = {
  apply_url?: string | null;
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
  const left = normalizeLocationKey(a);
  const right = normalizeLocationKey(b);
  if (!left || !right) return true;
  return left === right || left.includes(right) || right.includes(left);
}

export function isDuplicateJob(job: DedupeCandidate, existingJobs: ExistingJob[]): boolean {
  if (job.apply_url && existingJobs.some((existing) => existing.apply_url === job.apply_url)) {
    return true;
  }

  const title = String(job.title || '').toLowerCase().trim();
  const company = String(job.company || '').toLowerCase().trim();
  if (!title || !company) return false;

  return existingJobs.some(
    (existing) =>
      String(existing.title || '').toLowerCase().trim() === title &&
      String(existing.company || '').toLowerCase().trim() === company &&
      locationsMatch(job.location, existing.location),
  );
}
