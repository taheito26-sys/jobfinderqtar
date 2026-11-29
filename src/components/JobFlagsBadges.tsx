import { Badge } from '@/components/ui/badge';
import { AlertTriangle, Info, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  computeJobFlags,
  flagsFromRawData,
  hasScamWarning,
  type JobFlag,
  type JobFlags,
} from '../../supabase/functions/_shared/job-flags';

function mergeFlags(a: JobFlags, b: JobFlags): JobFlags {
  const byCode = new Map<string, JobFlag>();
  for (const flag of [...a.eligibility, ...b.eligibility]) {
    if (!byCode.has(`e:${flag.code}`)) byCode.set(`e:${flag.code}`, flag);
  }
  const warnings = new Map<string, JobFlag>();
  for (const flag of [...a.warnings, ...b.warnings]) {
    if (!warnings.has(flag.code)) warnings.set(flag.code, flag);
  }
  return {
    eligibility: Array.from(byCode.values()),
    warnings: Array.from(warnings.values()),
    listing_page: a.listing_page || b.listing_page,
    computed_at: new Date().toISOString(),
  };
}

/** Stored flags are computed at import time; recompute from the current text so
 *  hydration updates and older rows without flags still show accurate signals. */
export function resolveJobFlags(job: any): JobFlags {
  const computed = computeJobFlags({
    title: job?.title,
    company: job?.company,
    description: job?.description,
    requirements: job?.requirements,
    url: job?.apply_url || job?.source_url,
  });
  const stored = flagsFromRawData(job?.raw_data);
  return stored ? mergeFlags(stored, computed) : computed;
}

export function jobFlagSummary(job: any): { warnings: number; critical: number; eligibility: number } {
  const flags = resolveJobFlags(job);
  const critical = flags.warnings.filter((flag) => flag.severity === 'critical').length;
  return {
    warnings: flags.warnings.filter((flag) => flag.code !== 'listing_page').length,
    critical,
    eligibility: flags.eligibility.length,
  };
}

/** Compact badge for job cards. */
export function JobWarningBadge({ job }: { job: any }) {
  const flags = resolveJobFlags(job);
  const real = flags.warnings.filter((flag) => flag.code !== 'listing_page');
  if (real.length === 0) return null;
  const critical = real.some((flag) => flag.severity === 'critical');
  return (
    <Badge
      variant="outline"
      className={`text-[10px] h-5 gap-1 ${
        critical
          ? 'border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300'
          : 'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
      }`}
      title={real.map((flag) => flag.label).join('\n')}
    >
      {critical ? <ShieldAlert className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
      {real.length}
    </Badge>
  );
}

/** Full panel for the job detail page: eligibility chips + warning list. */
export function JobFlagsPanel({ job }: { job: any }) {
  const flags = resolveJobFlags(job);
  const eligibility = flags.eligibility;
  const warnings = flags.warnings.filter((flag) => flag.code !== 'listing_page');
  if (eligibility.length === 0 && warnings.length === 0) return null;

  return (
    <div className="mt-4 space-y-2">
      {eligibility.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {eligibility.map((flag) => (
            <Badge key={flag.code} variant="outline" className="text-xs font-normal">
              <Info className="w-3 h-3 mr-1 text-muted-foreground" />
              {flag.label}
            </Badge>
          ))}
        </div>
      )}
      {warnings.map((flag) => {
        const critical = flag.severity === 'critical';
        return (
          <div
            key={flag.code}
            className={`flex items-start gap-2 rounded-lg border p-3 text-xs ${
              critical
                ? 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300'
                : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300'
            }`}
          >
            {critical ? (
              <ShieldAlert className="w-4 h-4 mt-0.5 flex-shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
            )}
            <p>
              <span className="font-medium">{critical ? 'Scam warning: ' : 'Check before applying: '}</span>
              {flag.label}
            </p>
          </div>
        );
      })}
      {warnings.length === 0 && eligibility.length > 0 && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
          No suspicious signals detected in the posting text.
        </p>
      )}
    </div>
  );
}
