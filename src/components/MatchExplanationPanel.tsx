import { useMemo } from 'react';
import { AlertTriangle, CheckCircle2, Info, ShieldAlert, Sparkles, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import {
  buildExplanationFromScores,
  MATCH_WEIGHTS,
  type MatchExplanation,
} from '../../supabase/functions/_shared/match-explanations';

interface MatchExplanationPanelProps {
  match: any;
  job?: any;
}

function scoreColor(score: number): string {
  if (score >= 70) return 'text-emerald-600 dark:text-emerald-400';
  if (score >= 50) return 'text-amber-600 dark:text-amber-400';
  return 'text-red-600 dark:text-red-400';
}

function progressColor(score: number): string {
  if (score >= 70) return '[&>div]:bg-emerald-500';
  if (score >= 50) return '[&>div]:bg-amber-500';
  return '[&>div]:bg-red-500';
}

function resolveExplanation(match: any, job?: any): { explanation: MatchExplanation; isStored: boolean } {
  const stored = match?.score_explanation || job?.raw_data?.match_explanation;
  if (stored && Array.isArray(stored.components)) {
    return { explanation: stored as MatchExplanation, isStored: true };
  }
  const method = match?.scoring_method === 'rules' ? 'rules' : 'ai';
  return {
    explanation: buildExplanationFromScores(match || {}, {
      method,
      reasons: Array.isArray(match?.match_reasons) ? match.match_reasons : [],
      gaps: Array.isArray(match?.missing_requirements) ? match.missing_requirements : [],
      blockers: Array.isArray(match?.blockers) ? match.blockers : [],
      summary: `Overall ${match?.overall_score ?? 0}/100. Re-score this job to generate a detailed, per-dimension explanation.`,
    }),
    isStored: false,
  };
}

const MatchExplanationPanel = ({ match, job }: MatchExplanationPanelProps) => {
  const { explanation, isStored } = useMemo(() => resolveExplanation(match, job), [match, job]);
  if (!match) return null;

  const recommendationLabel = explanation.recommendation === 'apply'
    ? 'Apply'
    : explanation.recommendation === 'review'
      ? 'Review'
      : 'Skip';
  const recommendationClass = explanation.recommendation === 'apply'
    ? 'bg-emerald-600 hover:bg-emerald-600 text-white'
    : explanation.recommendation === 'review'
      ? 'bg-amber-500 hover:bg-amber-500 text-white'
      : 'bg-red-600 hover:bg-red-600 text-white';

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="text-base flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-primary" />
            Why this score
          </CardTitle>
          <div className="flex items-center gap-1.5">
            <Badge variant="outline" className="text-[10px]">
              {explanation.method === 'rules' ? 'Rule-based' : 'AI-scored'}
            </Badge>
            <Badge className={recommendationClass}>{recommendationLabel}</Badge>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">{explanation.summary}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        {explanation.blockers.length > 0 && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-2.5 dark:border-red-900 dark:bg-red-950/30">
            <p className="flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-300">
              <ShieldAlert className="w-3.5 h-3.5" /> Blockers
            </p>
            <ul className="mt-1 space-y-1">
              {explanation.blockers.map((blocker, index) => (
                <li key={index} className="flex items-start gap-1.5 text-xs text-red-700 dark:text-red-300">
                  <XCircle className="mt-0.5 w-3 h-3 flex-shrink-0" /> {blocker}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="space-y-3">
          {explanation.components.map((component) => (
            <div key={component.key}>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-1.5 font-medium text-foreground">
                  {component.status === 'strength' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  ) : component.status === 'gap' ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-red-500" />
                  ) : (
                    <Info className="w-3.5 h-3.5 text-muted-foreground" />
                  )}
                  {component.label}
                  <span className="text-[10px] font-normal text-muted-foreground">
                    {MATCH_WEIGHTS[component.key]}% weight
                  </span>
                </span>
                <span className={`font-mono font-semibold ${scoreColor(component.score)}`}>
                  {component.score}
                </span>
              </div>
              <Progress value={component.score} className={`mt-1 h-1.5 ${progressColor(component.score)}`} />
              <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                {component.explanation}
              </p>
              {component.evidence.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {component.evidence.slice(0, 5).map((item, index) => (
                    <Badge key={`${component.key}-${index}`} variant="secondary" className="text-[10px] font-normal">
                      {item}
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        {explanation.reasons.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-medium text-foreground">Strengths</p>
            <ul className="space-y-1">
              {explanation.reasons.slice(0, 4).map((reason, index) => (
                <li key={index} className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
                  <CheckCircle2 className="mt-0.5 w-3 h-3 flex-shrink-0 text-emerald-600" /> {reason}
                </li>
              ))}
            </ul>
          </div>
        )}

        {explanation.gaps.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-medium text-foreground">Gaps to address</p>
            <ul className="space-y-1">
              {explanation.gaps.slice(0, 4).map((gap, index) => (
                <li key={index} className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
                  <AlertTriangle className="mt-0.5 w-3 h-3 flex-shrink-0 text-amber-500" /> {gap}
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="border-t border-border/60 pt-2 text-[10px] leading-snug text-muted-foreground">
          {isStored
            ? 'Scores are weighted: hard requirements 25%, skills 20%, title/seniority/location 10% each, industry 8%, compensation 7%, language and work auth 5% each.'
            : 'This is a legacy score without a stored breakdown; re-score the job to see evidence for every dimension.'}
          {explanation.method === 'rules' && ' Rule-based scoring runs without an AI key; add one in Settings for deeper AI analysis.'}
        </p>
      </CardContent>
    </Card>
  );
};

export default MatchExplanationPanel;
