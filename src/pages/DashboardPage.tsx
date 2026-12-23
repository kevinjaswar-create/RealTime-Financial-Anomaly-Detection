import React, { useCallback, useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Play, RotateCcw, Square } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api.ts';
import type {
  AlertItem,
  DatasetInfo,
  DriftEvent,
  ModelSummary,
  PageRoute,
  PredictionResult,
  PsiFeatureReport,
} from '../lib/types.ts';
import { useRealtime } from '../context/RealtimeContext.tsx';
import {
  AlertStatusLabel,
  EmptyState,
  MetricBlock,
  NoticeStrip,
  PageHeader,
  Panel,
  PrimaryButton,
  RiskLabel,
  TableSkeleton,
  formatCurrency,
  formatTime,
} from '../components/UiPrimitives.tsx';

interface DashboardData {
  totalProcessed: number;
  normalCount: number;
  suspiciousCount: number;
  avgAnomalyScore: number;
  avgLatencyMs: number;
  openAlerts: number;
  totalDriftEvents: number;
  activeDriftEvents: number;
  trustedBufferCount: number;
  replayBufferCount: number;
  streamCursor: number;
  testTotal: number;
  activeModel: ModelSummary | null;
  activeDataset: DatasetInfo | null;
  adwinWindowSize: number;
  adwinMeanError: number;
  recentPredictions: PredictionResult[];
  recentAlerts: AlertItem[];
  recentDrift: DriftEvent[];
  psiReports: PsiFeatureReport[];
  trendSeries: { tx: string; step: number; error: number; score: number; threshold: number; flagged: number }[];
  streamRunning: boolean;
}

export function DashboardPage({ onNavigate }: { onNavigate: (r: PageRoute) => void }) {
  const { subscribe, streamRunning, setStreamRunning, pushToast } = useRealtime();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [riskFilter, setRiskFilter] = useState<'all' | 'flagged'>('all');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get<DashboardData>('/dashboard');
      setData(res.data);
      setStreamRunning(res.data.streamRunning);
      setError(null);
    } catch (err) {
      setError(extractErrorMessage(err, 'Unable to load dashboard data.'));
    } finally {
      setLoading(false);
    }
  }, [setStreamRunning]);

  useEffect(() => {
    load();
  }, [load]);

  // Refresh dashboard cleanly on real WebSocket server events (no setInterval polling)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        load();
      }, 280);
    };
    const u1 = subscribe('transaction:scored', schedule);
    const u2 = subscribe('drift:detected', schedule);
    const u3 = subscribe('alert:created', schedule);
    const u4 = subscribe('alert:updated', schedule);
    const u5 = subscribe('model:updated', schedule);
    const u6 = subscribe('dataset:updated', schedule);
    const u7 = subscribe('adaptation:completed', schedule);
    return () => {
      u1();
      u2();
      u3();
      u4();
      u5();
      u6();
      u7();
      if (timer) clearTimeout(timer);
    };
  }, [subscribe, load]);

  const handleBatch = async () => {
    setBusy(true);
    try {
      const { data: res } = await api.post('/predict/batch', { count: 80 });
      pushToast({
        tone: 'info',
        title: `Scored ${res.processed} transactions`,
        detail: `${res.flaggedCount} flagged · ${res.driftEventsCount} drift events`,
      });
      await load();
    } catch (err) {
      pushToast({ tone: 'danger', title: 'Batch scoring failed', detail: extractErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleStreamToggle = async () => {
    setBusy(true);
    try {
      if (streamRunning) {
        await api.post('/stream/stop');
        setStreamRunning(false);
      } else {
        await api.post('/stream/start', { intervalMs: 550, batchPerTick: 4 });
        setStreamRunning(true);
      }
    } catch (err) {
      pushToast({ tone: 'danger', title: 'Stream error', detail: extractErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    setBusy(true);
    try {
      await api.post('/stream/reset');
      await load();
      pushToast({ tone: 'info', title: 'Monitoring stream reset' });
    } catch (err) {
      pushToast({ tone: 'danger', title: 'Reset failed', detail: extractErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <PageHeader title="Real-Time Monitoring Dashboard" />
        <TableSkeleton rows={6} cols={5} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-4">
        <PageHeader title="Real-Time Monitoring Dashboard" />
        <NoticeStrip tone="danger">{error}</NoticeStrip>
      </div>
    );
  }

  const hasDataset = Boolean(data?.activeDataset);
  const hasModel = Boolean(data?.activeModel);

  const visibleTx = (data?.recentPredictions ?? []).filter((p) =>
    riskFilter === 'flagged' ? p.flagged : true,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Real-Time Monitoring Dashboard"
        description={
          data?.activeDataset
            ? `${data.activeDataset.name} · ${data.activeModel ? `Active model ${data.activeModel.version}` : 'No model trained yet'}`
            : 'Live view of self-supervised anomaly scoring, ADWIN/PSI concept drift, and alert triage.'
        }
        actions={
          hasModel ? (
            <>
              <PrimaryButton variant="secondary" onClick={handleBatch} disabled={busy || streamRunning}>
                Score Next 80
              </PrimaryButton>
              <PrimaryButton onClick={handleStreamToggle} disabled={busy}>
                <span className="flex items-center gap-1.5">
                  {streamRunning ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  {streamRunning ? 'Stop Stream' : 'Start Live Stream'}
                </span>
              </PrimaryButton>
              <PrimaryButton variant="secondary" onClick={handleReset} disabled={busy}>
                <span className="flex items-center gap-1.5">
                  <RotateCcw className="w-3 h-3" />
                  Reset
                </span>
              </PrimaryButton>
            </>
          ) : (
            <PrimaryButton onClick={() => onNavigate(hasDataset ? 'anomaly-detection' : 'upload')}>
              {hasDataset ? 'Train SSL Model' : 'Upload Dataset'}
            </PrimaryButton>
          )
        }
      />

      {!hasDataset && (
        <EmptyState
          title="No transaction dataset loaded yet"
          description="Upload a PaySim, ULB, IEEE-CIS, or custom CSV dataset—or generate a clearly labelled synthetic controlled-drift benchmark—to begin training and real-time monitoring."
          actionLabel="Go to Transaction Upload"
          onAction={() => onNavigate('upload')}
        />
      )}

      {hasDataset && !hasModel && (
        <NoticeStrip tone="warning">
          Dataset loaded ({data?.activeDataset?.validRowCount.toLocaleString()} valid rows). Train the
          self-supervised Masked Autoencoder on the Anomaly Detection page before scoring transactions.
        </NoticeStrip>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
        <MetricBlock
          label="Transactions Scored"
          value={(data?.totalProcessed ?? 0).toLocaleString()}
          meta={`${data?.streamCursor ?? 0} / ${data?.testTotal ?? 0} test split`}
        />
        <MetricBlock
          label="Normal"
          value={(data?.normalCount ?? 0).toLocaleString()}
          tone="green"
          meta="Below threshold"
        />
        <MetricBlock
          label="Suspicious"
          value={(data?.suspiciousCount ?? 0).toLocaleString()}
          tone={data && data.suspiciousCount > 0 ? 'crimson' : 'default'}
          meta="High or Critical"
        />
        <MetricBlock
          label="Open Alerts"
          value={data?.openAlerts ?? 0}
          tone={data && data.openAlerts > 0 ? 'amber' : 'default'}
          meta="Awaiting review"
        />
        <MetricBlock
          label="Drift Events"
          value={data?.totalDriftEvents ?? 0}
          tone={data && data.activeDriftEvents > 0 ? 'amber' : 'default'}
          meta={`${data?.activeDriftEvents ?? 0} unadapted`}
        />
        <MetricBlock
          label="Avg Latency"
          value={`${(data?.avgLatencyMs ?? 0).toFixed(2)} ms`}
          tone="cobalt"
          meta={`ADWIN win: ${data?.adwinWindowSize ?? 0}`}
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <Panel
          title="Reconstruction Error Stream"
          subtitle="Measured MSE against calibrated threshold (not a fraud probability)"
          className="xl:col-span-8"
          action={
            data?.activeModel && (
              <span className="text-xs font-mono tabular-nums text-[#475569]">
                thr = {data.activeModel.threshold.toFixed(4)}
              </span>
            )
          }
        >
          {data && data.trendSeries.length > 0 ? (
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data.trendSeries} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid stroke="#E2E8F0" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="step" tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748B' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      border: '1px solid #E2E8F0',
                      fontSize: '12px',
                    }}
                  />
                  {data.activeModel && (
                    <ReferenceLine
                      y={data.activeModel.threshold}
                      stroke="#DC2626"
                      strokeDasharray="4 4"
                      label={{ value: 'Threshold', fill: '#DC2626', fontSize: 11, position: 'insideTopRight' }}
                    />
                  )}
                  <Area
                    type="monotone"
                    dataKey="error"
                    name="Recon Error"
                    stroke="#2563EB"
                    fill="#DBEAFE"
                    strokeWidth={1.75}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-64 flex items-center justify-center text-sm text-[#64748B]">
              Score incoming transactions or start the live stream to populate the error curve.
            </div>
          )}
        </Panel>

        <Panel
          title="Feature Drift (Top PSI)"
          subtitle="Reference baseline vs. recent scoring window"
          className="xl:col-span-4"
          action={
            <button
              type="button"
              onClick={() => onNavigate('drift')}
              className="text-xs font-medium text-[#2563EB] hover:underline cursor-pointer"
            >
              Inspect
            </button>
          }
        >
          {data && data.psiReports.length > 0 ? (
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={data.psiReports.slice(0, 6)}
                  layout="vertical"
                  margin={{ top: 4, right: 16, left: 24, bottom: 0 }}
                >
                  <CartesianGrid stroke="#E2E8F0" strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis type="category" dataKey="feature" width={95} tick={{ fontSize: 10, fill: '#334155' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      border: '1px solid #E2E8F0',
                      fontSize: '12px',
                    }}
                  />
                  <ReferenceLine x={0.2} stroke="#DC2626" strokeDasharray="3 3" />
                  <Bar dataKey="psi" name="PSI" fill="#2563EB" radius={[0, 3, 3, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-64 flex items-center justify-center text-sm text-[#64748B] text-center px-4">
              At least 30 scored transactions are required before computing PSI feature drift.
            </div>
          )}
        </Panel>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <Panel
          title="Recent Scored Transactions"
          subtitle="Click Analysis in the sidebar to inspect per-feature reconstruction error"
          className="xl:col-span-7"
          action={
            <div className="flex items-center gap-1 p-0.5 bg-[#F1F5F9] rounded-md">
              <button
                type="button"
                onClick={() => setRiskFilter('all')}
                className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer ${
                  riskFilter === 'all' ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#64748B]'
                }`}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setRiskFilter('flagged')}
                className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer ${
                  riskFilter === 'flagged' ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#64748B]'
                }`}
              >
                Flagged
              </button>
            </div>
          }
        >
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                  <th className="py-2 text-left font-medium">Transaction</th>
                  <th className="py-2 text-left font-medium">Type</th>
                  <th className="py-2 text-right font-medium">Amount</th>
                  <th className="py-2 text-right font-medium">Error</th>
                  <th className="py-2 text-right font-medium">Score (x Thr)</th>
                  <th className="py-2 text-left font-medium pl-4">Risk</th>
                  <th className="py-2 text-right font-medium">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {visibleTx.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-[#64748B]">
                      No scored transactions match the current filter.
                    </td>
                  </tr>
                ) : (
                  visibleTx.slice(0, 10).map((p) => (
                    <tr key={p.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-2.5 font-mono text-[#0F172A]">{p.transactionId}</td>
                      <td className="py-2.5 text-[#334155]">{p.type}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-[#0F172A]">
                        {formatCurrency(p.amount)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-[#334155]">
                        {p.reconstructionError.toFixed(4)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-[#0F172A]">
                        {p.anomalyScore.toFixed(2)}x
                      </td>
                      <td className="py-2.5 pl-4">
                        <RiskLabel level={p.riskLevel} />
                      </td>
                      <td className="py-2.5 text-right font-mono text-[#64748B]">
                        {formatTime(p.analyzedAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel
          title="Recent Alerts & Adaptation Status"
          subtitle={`Trusted buffer: ${data?.trustedBufferCount ?? 0} · Replay memory: ${data?.replayBufferCount ?? 0}`}
          className="xl:col-span-5"
          action={
            <button
              type="button"
              onClick={() => onNavigate('alerts')}
              className="text-xs font-medium text-[#2563EB] hover:underline cursor-pointer"
            >
              Manage alerts
            </button>
          }
        >
          {data && data.recentAlerts.length > 0 ? (
            <div className="divide-y divide-[#F1F5F9]">
              {data.recentAlerts.slice(0, 6).map((a) => (
                <div key={a.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-mono font-medium text-[#0F172A] truncate">
                      {a.transactionId} · {a.type}
                    </div>
                    <div className="text-[#64748B] mt-0.5 tabular-nums">
                      {formatCurrency(a.amount)} · {a.anomalyScore.toFixed(2)}x threshold
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div>
                      <RiskLabel level={a.riskLevel} />
                    </div>
                    <div className="mt-0.5">
                      <AlertStatusLabel status={a.status} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-[#64748B]">
              No High or Critical alerts generated yet.
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
