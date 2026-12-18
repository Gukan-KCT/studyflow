import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Gauge, ArrowDownToLine, Coins, Timer, CheckCircle2, XCircle, Cpu, Zap, Layers, ChevronLeft, ChevronRight,
} from 'lucide-react';
import { api } from '../api.js';
import PageShell from '../components/PageShell.jsx';
import {
  Card, CardHeader, Button, Select, Input, Badge, Spinner, ErrorState, EmptyState, ProgressBar,
} from '../components/ui.jsx';
import { formatDate } from '../lib/format.js';

/* ── Range handling ──────────────────────────────────────────────────────── */

const RANGES = [
  { key: 'today', label: 'Today' },
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: 'custom', label: 'Custom' },
];

function rangeToQuery(rangeKey, custom) {
  const now = new Date();
  const to = now.toISOString();
  const dayStart = (d) => {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    return x.toISOString();
  };
  if (rangeKey === 'today') return { from: dayStart(now), to };
  if (rangeKey === '7d') return { from: dayStart(now.getTime() - 6 * 86400_000), to };
  if (rangeKey === '30d') return { from: dayStart(now.getTime() - 29 * 86400_000), to };
  return { from: custom.from, to: custom.to };
}

function fmtTokens(n) {
  if (n == null) return '—';
  return n.toLocaleString();
}

function fmtCost(usd) {
  if (usd == null) return 'Cost unavailable';
  return `$${usd < 0.01 && usd > 0 ? usd.toFixed(4) : usd.toFixed(2)}`;
}

function StatCard({ icon: Icon, label, value, sub, tone = 'indigo' }) {
  const tones = {
    indigo: 'bg-indigo-50 text-indigo-600',
    green: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600',
    violet: 'bg-violet-50 text-violet-600',
    red: 'bg-rose-50 text-rose-600',
  };
  return (
    <Card className="p-5">
      <div className="flex items-center gap-3">
        <div className={`grid size-10 shrink-0 place-items-center rounded-lg ${tones[tone]}`}>
          <Icon aria-hidden className="size-5" />
        </div>
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-400">{label}</p>
          <p className="text-xl font-bold text-slate-900">{value}</p>
          {sub && <p className="text-xs text-slate-400">{sub}</p>}
        </div>
      </div>
    </Card>
  );
}

function BreakdownTable({ title, icon: Icon, rows }) {
  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <Icon aria-hidden className="size-4 text-indigo-500" /> {title}
          </span>
        }
      />
      {rows.length === 0 ? (
        <EmptyState title="No usage yet" description="Records appear here after the first AI request in this range." />
      ) : (
        <ul className="divide-y divide-slate-100">
          {rows.map((r) => (
            <li key={r.key} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm">
              <span className="min-w-32 flex-1 truncate font-medium text-slate-800">{r.key}</span>
              <span className="text-slate-500">{fmtTokens(r.totalTokens)} tokens</span>
              <span className="text-slate-400">{fmtTokens(r.inputTokens)} in / {fmtTokens(r.outputTokens)} out</span>
              <Badge tone="slate">{r.requests} requests{r.errors ? ` · ${r.errors} err` : ''}</Badge>
              <span className="w-24 text-right text-xs text-slate-500">{fmtCost(r.costUsd)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function Usage() {
  const [rangeKey, setRangeKey] = useState('30d');
  const [custom, setCustom] = useState({
    from: new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10),
    to: new Date().toISOString().slice(0, 10),
  });
  const [filters, setFilters] = useState({ provider: '', model: '', feature: '', status: '' });
  const [page, setPage] = useState(1);

  // Memoized so from/to are STABLE across re-renders — recomputing them during
  // render (new Date() each pass) changes the query keys every render and
  // sends React Query into an infinite refetch loop.
  const range = useMemo(
    () =>
      rangeToQuery(rangeKey, {
        from: new Date(`${custom.from}T00:00:00`).toISOString(),
        to: new Date(`${custom.to}T23:59:59`).toISOString(),
      }),
    [rangeKey, custom.from, custom.to]
  );
  const baseQuery = useMemo(() => {
    const params = new URLSearchParams({ from: range.from, to: range.to });
    for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
    return params.toString();
  }, [range.from, range.to, filters]);

  const overview = useQuery({ queryKey: ['usage-overview', baseQuery], queryFn: () => api.get(`/usage/overview?${baseQuery}`) });
  const daily = useQuery({ queryKey: ['usage-daily', baseQuery], queryFn: () => api.get(`/usage/daily?${baseQuery}`) });
  const byProvider = useQuery({ queryKey: ['usage-breakdown-provider', baseQuery], queryFn: () => api.get(`/usage/breakdown?dim=provider&${baseQuery}`) });
  const byModel = useQuery({ queryKey: ['usage-breakdown-model', baseQuery], queryFn: () => api.get(`/usage/breakdown?dim=model&${baseQuery}`) });
  const byFeature = useQuery({ queryKey: ['usage-breakdown-feature', baseQuery], queryFn: () => api.get(`/usage/breakdown?dim=feature&${baseQuery}`) });
  const history = useQuery({
    queryKey: ['usage-history', baseQuery, page],
    queryFn: () => api.get(`/usage/history?${baseQuery}&page=${page}&pageSize=15`),
  });

  const exportCsv = async () => {
    const res = await fetch(`/api/usage/export.csv?${baseQuery}`, { credentials: 'same-origin' });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `studyflow-usage-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const o = overview.data?.overview;
  const pricing = overview.data?.pricing;
  const dailyRows = daily.data?.daily ?? [];
  const maxDaily = Math.max(1, ...dailyRows.map((d) => d.totalTokens ?? 0));
  const totalPages = history.data ? Math.max(1, Math.ceil(history.data.total / history.data.pageSize)) : 1;

  const loading = overview.status === 'pending';
  const failed = overview.status === 'error';

  return (
    <PageShell
      tour="usage-header"
      title="Usage"
      description="AI request and token analytics for your account"
      actions={
        <Button variant="secondary" size="sm" onClick={exportCsv} disabled={loading}>
          <ArrowDownToLine aria-hidden className="size-4" /> Export CSV
        </Button>
      }
    >
      {/* Range + filters */}
      <Card className="mb-6 p-4" data-tour="usage-filters">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex rounded-lg bg-slate-100 p-1" role="tablist" aria-label="Date range">
            {RANGES.map((r) => (
              <button
                key={r.key}
                role="tab"
                aria-selected={rangeKey === r.key}
                onClick={() => { setRangeKey(r.key); setPage(1); }}
                className={`rounded-md px-3 py-1.5 text-sm font-medium transition-all ${
                  rangeKey === r.key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
          {rangeKey === 'custom' && (
            <div className="flex items-center gap-2">
              <Input type="date" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className="w-38" aria-label="From date" />
              <span className="text-slate-400">→</span>
              <Input type="date" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className="w-38" aria-label="To date" />
            </div>
          )}
          <span className="flex-1" />
          <Select value={filters.provider} onChange={(e) => { setFilters((f) => ({ ...f, provider: e.target.value })); setPage(1); }} className="w-40" aria-label="Provider filter">
            <option value="">All providers</option>
            {(byProvider.data?.breakdown ?? []).map((r) => <option key={r.key} value={r.key}>{r.key}</option>)}
          </Select>
          <Select value={filters.feature} onChange={(e) => { setFilters((f) => ({ ...f, feature: e.target.value })); setPage(1); }} className="w-40" aria-label="Feature filter">
            <option value="">All features</option>
            {(byFeature.data?.breakdown ?? []).map((r) => <option key={r.key} value={r.key}>{r.key}</option>)}
          </Select>
          <Select value={filters.status} onChange={(e) => { setFilters((f) => ({ ...f, status: e.target.value })); setPage(1); }} className="w-36" aria-label="Status filter">
            <option value="">All statuses</option>
            <option value="success">Success</option>
            <option value="error">Error</option>
          </Select>
        </div>
      </Card>

      {loading && <Spinner label="Loading usage…" />}
      {failed && <ErrorState error={overview.error} onRetry={overview.refetch} />}

      {o && (
        <>
          {/* Stat cards */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-tour="usage-stats">
            <StatCard icon={Layers} label="Total tokens" value={fmtTokens(o.totalTokens)} sub={`${fmtTokens(o.inputTokens)} in · ${fmtTokens(o.outputTokens)} out`} />
            <StatCard icon={Zap} label="AI requests" value={fmtTokens(o.requests)} sub={`avg ${o.avgLatencyMs != null ? `${o.avgLatencyMs}ms` : '—'} · ${fmtTokens(o.cachedTokens)} cached`} tone="violet" />
            <StatCard icon={CheckCircle2} label="Successful" value={fmtTokens(o.success)} tone="green" />
            <StatCard icon={XCircle} label="Failed" value={fmtTokens(o.errors)} tone={o.errors > 0 ? 'red' : 'green'} />
          </div>

          {/* Cost estimate */}
          <Card className="mt-4 p-4">
            <div className="flex flex-wrap items-center gap-3">
              <Coins aria-hidden className="size-5 text-amber-500" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-slate-900">
                  {fmtCost(o.costUsd)}
                  <Badge tone="amber" className="ml-2">estimate</Badge>
                </p>
                <p className="text-xs text-slate-400">
                  {o.costUsd != null
                    ? `${pricing?.disclaimer} · pricing: ${pricing?.source} · updated ${pricing?.updatedAt}. Reasoning tokens: ${fmtTokens(o.reasoningTokens)}.`
                    : `No pricing configured for the models used in this range · ${pricing?.disclaimer}.`}
                </p>
              </div>
            </div>
          </Card>

          {/* Daily chart */}
          <Card className="mt-6">
            <CardHeader title="Daily usage" description="Total tokens per day" />
            <div className="px-5 pb-5 pt-3">
              {dailyRows.length === 0 ? (
                <EmptyState icon={Gauge} title="No usage in this range" description="AI requests appear here as you generate summaries, flashcards, quizzes and tutoring chats." />
              ) : (
                <div className="flex h-36 items-end gap-1.5" role="img" aria-label="Daily token usage chart">
                  {dailyRows.map((d) => (
                    <div key={d.day} className="group relative flex flex-1 flex-col items-center justify-end">
                      <span className="mb-1 hidden text-[10px] font-semibold text-slate-600 group-hover:block">
                        {(d.totalTokens ?? 0).toLocaleString()}
                      </span>
                      <div
                        className={`w-full rounded-t-md transition-all ${d.totalTokens > 0 ? 'bg-indigo-500 group-hover:bg-indigo-400' : 'bg-slate-100'}`}
                        style={{ height: `${Math.max(d.totalTokens > 0 ? 6 : 3, ((d.totalTokens ?? 0) / maxDaily) * 100)}%` }}
                        title={`${d.day}: ${d.requests} requests, ${fmtTokens(d.totalTokens)} tokens`}
                      />
                      <span className="mt-1 text-[10px] text-slate-400">{d.day.slice(5)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Card>

          {/* Breakdowns */}
          <div className="mt-6 grid gap-4 lg:grid-cols-3">
            <BreakdownTable title="By provider" icon={Cpu} rows={byProvider.data?.breakdown ?? []} />
            <BreakdownTable title="By model" icon={Timer} rows={byModel.data?.breakdown ?? []} />
            <BreakdownTable title="By feature" icon={Gauge} rows={byFeature.data?.breakdown ?? []} />
          </div>

          {/* History */}
          <Card className="mt-6">
            <CardHeader
              title="Request history"
              description={history.data ? `${history.data.total} records · page ${history.data.page} of ${totalPages}` : 'Loading…'}
            />
            {history.status === 'pending' ? (
              <Spinner label="" />
            ) : (history.data?.records ?? []).length === 0 ? (
              <EmptyState title="No requests match these filters" description="Adjust the range or filters, or make an AI request first." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-400">
                      <th className="px-5 py-2.5 font-medium">When</th>
                      <th className="px-3 py-2.5 font-medium">Provider</th>
                      <th className="px-3 py-2.5 font-medium">Model</th>
                      <th className="px-3 py-2.5 font-medium">Feature</th>
                      <th className="px-3 py-2.5 text-right font-medium">In</th>
                      <th className="px-3 py-2.5 text-right font-medium">Out</th>
                      <th className="px-3 py-2.5 text-right font-medium">Total</th>
                      <th className="px-3 py-2.5 text-right font-medium">Duration</th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-5 py-2.5 text-right font-medium">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(history.data?.records ?? []).map((r) => (
                      <tr key={r.id} className="border-b border-slate-50 hover:bg-slate-50/60">
                        <td className="px-5 py-2.5 text-slate-500">{new Date(r.createdAt).toLocaleString()}</td>
                        <td className="px-3 py-2.5 text-slate-700">{r.provider}</td>
                        <td className="px-3 py-2.5 text-slate-500">{r.model}</td>
                        <td className="px-3 py-2.5 text-slate-500">{r.feature}</td>
                        <td className="px-3 py-2.5 text-right text-slate-600">{fmtTokens(r.inputTokens)}</td>
                        <td className="px-3 py-2.5 text-right text-slate-600">{fmtTokens(r.outputTokens)}</td>
                        <td className="px-3 py-2.5 text-right font-medium text-slate-800">{fmtTokens(r.totalTokens)}</td>
                        <td className="px-3 py-2.5 text-right text-slate-500">{r.latencyMs}ms</td>
                        <td className="px-3 py-2.5">
                          {r.status === 'success' ? (
                            <Badge tone="green">success</Badge>
                          ) : (
                            <Badge tone="red" title={`Error category: ${r.errorKind ?? 'unknown'}`}>{r.errorKind ?? 'error'}</Badge>
                          )}
                        </td>
                        <td className="px-5 py-2.5 text-right text-xs text-slate-500">{fmtCost(r.costUsd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3">
              <span className="text-xs text-slate-400">
                Token counts are provider-reported; “—” means the provider did not report usage for that request.
              </span>
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  <ChevronLeft aria-hidden className="size-4" /> Prev
                </Button>
                <span className="text-sm text-slate-500">{page} / {totalPages}</span>
                <Button variant="secondary" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                  Next <ChevronRight aria-hidden className="size-4" />
                </Button>
              </div>
            </div>
          </Card>
        </>
      )}
    </PageShell>
  );
}
//
