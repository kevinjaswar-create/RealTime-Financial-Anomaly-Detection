import React, { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api, extractErrorMessage } from '../lib/api.ts';
import { syncDriftToFirestore } from '../lib/firebase.ts';
import type { DriftEvent, PageRoute, PsiFeatureReport } from '../lib/types.ts';
import { useRealtime } from '../context/RealtimeContext.tsx';
import {
  NoticeStrip,
  PageHeader,
  Panel,
  PrimaryButton,
  formatDateTime,
} from '../components/UiPrimitives.tsx';

export function DriftMonitoringPage({ onNavigate }: { onNavigate: (r: PageRoute) => void }) {
  const { subscribe, pushToast } = useRealtime();
  const [events, setEvents] = useState<DriftEvent[]>([]);
  const [psiReports, setPsiReports] = useState<PsiFeatureReport[]>([]);
  const [windowData, setWindowData] = useState<{ tx: string; step: number; error: number; threshold: number }[]>([]);
  const [config, setConfig] = useState({
    adwinDelta: 0.004,
    adwinMinWindow: 20,
    psiModerate: 0.1,
    psiHigh: 0.2,
  });
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/drift');
      setEvents(data.events ?? []);
      setPsiReports(data.psiReports ?? []);
      setWindowData(data.predictionsWindow ?? []);
      if (data.config) setConfig(data.config);
      setError(null);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    load();
    const u1 = subscribe('drift:detected', (payload) => {
      syncDriftToFirestore(payload as DriftEvent);
      load();
    });
    const u2 = subscribe('transaction:scored', load);
    return () => {
      u1();
      u2();
    };
  }, [load, subscribe]);

  const handleSaveConfig = async () => {
    try {
      await api.patch('/drift/config', config);
      pushToast({ tone: 'success', title: 'Drift detector thresholds updated' });
    } catch (err) {
      pushToast({ tone: 'danger', title: 'Save failed', detail: extractErrorMessage(err) });
    }
  };

  const handleDismiss = async (id: string) => {
    try {
      await api.patch(`/drift/${id}`, { status: 'Dismissed' });
      await load();
    } catch (err) {
      pushToast({ tone: 'danger', title: 'Action failed', detail: extractErrorMessage(err) });
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Concept Drift Monitoring (ADWIN & PSI)"
        description="Statistical detection of sustained abrupt and gradual shifts in reconstruction error and input feature distributions."
        actions={
          <PrimaryButton onClick={() => onNavigate('adaptive')}>
            Open Adaptive Learning
          </PrimaryButton>
        }
      />

      <NoticeStrip tone="info">
        An isolated anomalous transaction never triggers concept drift. ADWIN enforces minimum
        sub-window sample lengths with Hoeffding bounds, and PSI requires at least 30 recent
        observations compared against baseline reference quantile bins.
      </NoticeStrip>

      {error && <NoticeStrip tone="danger">{error}</NoticeStrip>}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <Panel
          title="ADWIN Monitored Error Stream"
          subtitle="Tracks mean shifts in reconstruction error across streaming sub-windows"
          className="xl:col-span-7"
        >
          {windowData.length > 0 ? (
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={windowData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid stroke="#E2E8F0" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="step" tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748B' }} />
                  <Tooltip contentStyle={{ backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', fontSize: '12px' }} />
                  <Line type="monotone" dataKey="error" name="Recon Error" stroke="#2563EB" dot={false} strokeWidth={1.75} isAnimationActive={false} />
                  <Line type="monotone" dataKey="threshold" name="Threshold" stroke="#DC2626" strokeDasharray="4 4" dot={false} strokeWidth={1.25} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-64 flex items-center justify-center text-sm text-[#64748B]">
              Score streaming transactions to populate the ADWIN monitoring curve.
            </div>
          )}
        </Panel>

        <Panel
          title="Feature Distribution Shift (PSI)"
          subtitle="0.10 = moderate shift · 0.20 = significant drift"
          className="xl:col-span-5"
        >
          {psiReports.length > 0 ? (
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={psiReports.slice(0, 8)} layout="vertical" margin={{ top: 4, right: 16, left: 28, bottom: 0 }}>
                  <CartesianGrid stroke="#E2E8F0" strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis type="category" dataKey="feature" width={105} tick={{ fontSize: 10, fill: '#334155' }} />
                  <Tooltip contentStyle={{ backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', fontSize: '12px' }} />
                  <ReferenceLine x={config.psiModerate} stroke="#D97706" strokeDasharray="3 3" />
                  <ReferenceLine x={config.psiHigh} stroke="#DC2626" strokeDasharray="3 3" />
                  <Bar dataKey="psi" name="PSI" fill="#2563EB" radius={[0, 3, 3, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-64 flex items-center justify-center text-sm text-[#64748B] text-center px-4">
              Score at least 30 test transactions to evaluate PSI against the training reference distribution.
            </div>
          )}
        </Panel>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <Panel title="Recorded Drift Events" className="xl:col-span-8">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                  <th className="py-2 text-left font-medium">Detector</th>
                  <th className="py-2 text-left font-medium">Target</th>
                  <th className="py-2 text-right font-medium">Stat</th>
                  <th className="py-2 text-right font-medium">Limit</th>
                  <th className="py-2 text-left font-medium pl-4">Severity</th>
                  <th className="py-2 text-left font-medium">Status</th>
                  <th className="py-2 text-right font-medium">Time</th>
                  <th className="py-2 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {events.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-[#64748B]">
                      No statistically significant drift events recorded yet.
                    </td>
                  </tr>
                ) : (
                  events.map((ev) => (
                    <tr key={ev.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-2.5 font-mono font-medium text-[#0F172A]">{ev.detector}</td>
                      <td className="py-2.5 text-[#334155] truncate max-w-[140px]">{ev.target}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{ev.statistic.toFixed(3)}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-[#64748B]">{ev.threshold.toFixed(3)}</td>
                      <td className={`py-2.5 pl-4 font-medium ${ev.severity === 'High' ? 'text-[#B91C1C]' : 'text-[#B45309]'}`}>
                        {ev.severity}
                      </td>
                      <td className="py-2.5 text-[#334155]">{ev.status}</td>
                      <td className="py-2.5 text-right font-mono text-[#64748B]">{formatDateTime(ev.detectedAt)}</td>
                      <td className="py-2.5 text-right whitespace-nowrap space-x-2">
                        {ev.status === 'Detected' && (
                          <>
                            <button
                              type="button"
                              onClick={() => onNavigate('adaptive')}
                              className="text-[#2563EB] hover:underline font-medium cursor-pointer"
                            >
                              Adapt
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDismiss(ev.id)}
                              className="text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                            >
                              Dismiss
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel title="Detector Parameters" className="xl:col-span-4">
          <div className="space-y-3 text-xs">
            <div>
              <label className="block text-[#475569] mb-1">ADWIN Confidence Delta</label>
              <input
                type="number"
                step={0.001}
                min={0.0005}
                max={0.05}
                value={config.adwinDelta}
                onChange={(e) => setConfig({ ...config, adwinDelta: Number(e.target.value) })}
                className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
              />
            </div>
            <div>
              <label className="block text-[#475569] mb-1">ADWIN Min Sub-Window</label>
              <input
                type="number"
                min={10}
                max={100}
                value={config.adwinMinWindow}
                onChange={(e) => setConfig({ ...config, adwinMinWindow: Number(e.target.value) })}
                className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
              />
            </div>
            <div>
              <label className="block text-[#475569] mb-1">PSI Moderate Shift</label>
              <input
                type="number"
                step={0.02}
                value={config.psiModerate}
                onChange={(e) => setConfig({ ...config, psiModerate: Number(e.target.value) })}
                className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
              />
            </div>
            <div>
              <label className="block text-[#475569] mb-1">PSI Significant Drift</label>
              <input
                type="number"
                step={0.02}
                value={config.psiHigh}
                onChange={(e) => setConfig({ ...config, psiHigh: Number(e.target.value) })}
                className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
              />
            </div>
            <PrimaryButton variant="secondary" onClick={handleSaveConfig}>
              Save Detector Config
            </PrimaryButton>
          </div>
        </Panel>
      </div>
    </div>
  );
}
