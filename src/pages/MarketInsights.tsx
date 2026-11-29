import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { AlertTriangle, BarChart3, Briefcase, CalendarClock, Languages, MapPin, Rss, Wallet } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import PageHeader from '@/components/PageHeader';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { buildMarketInsights, QAR_MINIMUM_WAGE, type MarketJob, type MarketSource } from '@/lib/market-insights';

const COLORS = ['#0ea5e9', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6', '#14b8a6', '#64748b', '#ec4899'];

function formatQar(value: number | null): string {
  if (value === null) return '—';
  return `QAR ${Math.round(value).toLocaleString()}`;
}

function ChartTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-border bg-card px-2.5 py-1.5 text-xs shadow-sm">
      {label && <p className="mb-0.5 font-medium text-foreground">{label}</p>}
      {payload.map((entry: any, index: number) => (
        <p key={index} className="text-muted-foreground">
          {entry.name}: <span className="font-mono text-foreground">{entry.value}</span>
        </p>
      ))}
    </div>
  );
}

const MarketInsights = () => {
  const { user } = useAuth();
  const [jobs, setJobs] = useState<MarketJob[]>([]);
  const [sources, setSources] = useState<MarketSource[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) return;
    const load = async () => {
      const [jobsRes, sourcesRes] = await Promise.all([
        supabase
          .from('jobs')
          .select('id,title,company,location,remote_type,seniority_level,employment_type,salary_min,salary_max,salary_currency,posted_at,created_at,source_id,status,description,raw_data')
          .eq('user_id', user.id),
        supabase
          .from('job_sources')
          .select('id,source_name,source_type')
          .eq('user_id', user.id),
      ]);
      setJobs((jobsRes.data || []) as MarketJob[]);
      setSources((sourcesRes.data || []) as MarketSource[]);
      setLoading(false);
    };
    void load();
  }, [user]);

  const insights = useMemo(() => buildMarketInsights(jobs, sources), [jobs, sources]);
  const titleChartData = useMemo(
    () => insights.topTitles.map((title) => ({
      ...title,
      name: title.name.length > 28 ? `${title.name.slice(0, 26)}…` : title.name,
    })),
    [insights.topTitles],
  );
  const topLocationMax = Math.max(1, ...insights.topLocations.map((item) => item.count));
  const topCompanyMax = Math.max(1, ...insights.topCompanies.map((item) => item.count));

  if (loading) {
    return <div className="animate-fade-in p-8 text-center text-muted-foreground">Loading market data...</div>;
  }

  if (insights.totalJobs === 0) {
    return (
      <div className="animate-fade-in">
        <PageHeader title="Qatar Market Insights" description="What your saved jobs say about the Qatari job market." />
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-3 py-14 text-center">
            <BarChart3 className="h-10 w-10 text-muted-foreground" />
            <div>
              <p className="font-medium text-foreground">No jobs to analyse yet</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Import or search for jobs and this dashboard will break down pay, locations, sources and posting trends.
              </p>
            </div>
            <Button asChild>
              <Link to="/jobs"><Rss className="mr-2 h-4 w-4" />Go to Job Feed</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="animate-fade-in space-y-5">
      <PageHeader
        title="Qatar Market Insights"
        description={`A snapshot of the ${insights.totalJobs.toLocaleString()} jobs in your feed — not a census of the whole market.`}
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Card>
          <CardContent className="p-3">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Briefcase className="h-3.5 w-3.5" />Active jobs</div>
            <p className="mt-1 text-2xl font-semibold text-foreground">{insights.activeJobs.toLocaleString()}</p>
            <p className="text-[10px] text-muted-foreground">{insights.totalJobs - insights.activeJobs} archived</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><CalendarClock className="h-3.5 w-3.5" />New this week</div>
            <p className="mt-1 text-2xl font-semibold text-foreground">{insights.newLast7Days}</p>
            <p className="text-[10px] text-muted-foreground">{insights.newLast30Days} in the last 30 days</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Wallet className="h-3.5 w-3.5" />Median pay</div>
            <p className="mt-1 text-2xl font-semibold text-foreground">{formatQar(insights.medianMonthlyQar)}</p>
            <p className="text-[10px] text-muted-foreground">per month, from {insights.salaryListed} listings</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><BarChart3 className="h-3.5 w-3.5" />Salary coverage</div>
            <p className="mt-1 text-2xl font-semibold text-foreground">{insights.salaryCoveragePct}%</p>
            <p className="text-[10px] text-muted-foreground">{insights.salaryListed} of {insights.totalJobs} listings show pay</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><AlertTriangle className="h-3.5 w-3.5" />Below minimum</div>
            <p className="mt-1 text-2xl font-semibold text-foreground">{insights.belowMinimumWage}</p>
            <p className="text-[10px] text-muted-foreground">below QAR {QAR_MINIMUM_WAGE.toLocaleString()}/month</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Languages className="h-3.5 w-3.5" />Arabic postings</div>
            <p className="mt-1 text-2xl font-semibold text-foreground">{insights.arabicSharePct}%</p>
            <p className="text-[10px] text-muted-foreground">{insights.arabicPostings} listings with Arabic text</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Top job titles</CardTitle></CardHeader>
          <CardContent>
            <div className="h-[300px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={titleChartData} layout="vertical" margin={{ left: 4, right: 12, top: 4, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="hsl(var(--border))" />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 10 }} />
                  <YAxis type="category" dataKey="name" width={130} tick={{ fontSize: 10 }} />
                  <Tooltip content={<ChartTooltip />} />
                  <Bar dataKey="count" name="Jobs" fill="#0ea5e9" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Where the jobs come from</CardTitle></CardHeader>
          <CardContent>
            <div className="h-[300px]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={insights.sourceMix}
                    dataKey="count"
                    nameKey="name"
                    innerRadius={60}
                    outerRadius={95}
                    paddingAngle={2}
                  >
                    {insights.sourceMix.map((entry, index) => (
                      <Cell key={entry.name} fill={COLORS[index % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip content={<ChartTooltip />} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Monthly salary distribution (QAR)</CardTitle></CardHeader>
          <CardContent>
            <div className="h-[280px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={insights.salaryBands} margin={{ left: 0, right: 8, top: 4, bottom: 24 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="label" tick={{ fontSize: 9 }} interval={0} angle={-15} textAnchor="end" height={50} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 10 }} />
                  <Tooltip content={<ChartTooltip />} />
                  <Bar dataKey="count" name="Jobs" fill="#22c55e" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            {insights.salaryListed === 0 && (
              <p className="mt-1 text-[11px] text-muted-foreground">
                No listings in your feed include a usable QAR salary yet. Salary extraction fills this chart as new jobs are imported or re-normalised.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Posting activity (last 8 weeks)</CardTitle></CardHeader>
          <CardContent>
            <div className="h-[280px]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={insights.postingTrend} margin={{ left: 0, right: 8, top: 4, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 10 }} />
                  <Tooltip content={<ChartTooltip />} />
                  <Area type="monotone" dataKey="count" name="Jobs posted" stroke="#8b5cf6" fill="#8b5cf6" fillOpacity={0.15} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <p className="text-[11px] text-muted-foreground">Based on each listing's original posted date, falling back to when it was imported.</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><MapPin className="h-4 w-4" />Top locations</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {insights.topLocations.map((location) => (
              <div key={location.name}>
                <div className="flex justify-between text-xs">
                  <span className="text-foreground">{location.name}</span>
                  <span className="font-mono text-muted-foreground">{location.count}</span>
                </div>
                <Progress value={(location.count / topLocationMax) * 100} className="mt-1 h-1.5" />
              </div>
            ))}
            {insights.topLocations.length === 0 && <p className="text-xs text-muted-foreground">No locations recorded.</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Top hiring companies</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {insights.topCompanies.map((company) => (
              <div key={company.name}>
                <div className="flex justify-between gap-2 text-xs">
                  <span className="truncate text-foreground">{company.name}</span>
                  <span className="font-mono text-muted-foreground">{company.count}</span>
                </div>
                <Progress value={(company.count / topCompanyMax) * 100} className="mt-1 h-1.5" />
              </div>
            ))}
            {insights.topCompanies.length === 0 && <p className="text-xs text-muted-foreground">No company names recorded.</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Work mode & seniority</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {insights.remoteMix.filter((item) => item.count > 0).map((item) => (
                <Badge key={item.name} variant="secondary" className="text-[11px]">
                  {item.name}: {item.count}
                </Badge>
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {insights.seniorityMix.map((item) => (
                <Badge key={item.name} variant="outline" className="text-[11px]">
                  {item.name}: {item.count}
                </Badge>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">
              Work mode is only as good as the source data; many external boards do not state it.
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Eligibility signals in your feed</CardTitle></CardHeader>
        <CardContent>
          {insights.eligibility.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {insights.eligibility.map((flag) => (
                <Badge key={flag.code} variant="outline" className="gap-1 text-[11px]">
                  {flag.label}
                  <span className="font-mono text-muted-foreground">{flag.count}</span>
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              No eligibility restrictions (nationality, QID, Arabic language, gender) have been detected in your feed yet.
            </p>
          )}
          <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
            These insights are descriptive, not predictive: they summarise jobs you have already saved or imported. Search more titles and locations to broaden the sample.
          </p>
        </CardContent>
      </Card>
    </div>
  );
};

export default MarketInsights;
