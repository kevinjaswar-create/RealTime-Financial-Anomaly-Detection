import React, { useCallback, useEffect, useState } from 'react';
import { api, extractErrorMessage } from '../lib/api.ts';
import { syncAdaptationToFirestore } from '../lib/firebase.ts';
import type { AdaptationRecord, BufferSampleSummary, DriftEvent } from '../lib/types.ts';
import { useRealtime } from '../context/RealtimeContext.tsx';
import {
  MetricBlock,
  NoticeStrip,
  PageHeader,
  Panel,
  PrimaryButton,
  formatDateTime,
} from '../components/UiPrimitives.tsx';

export function AdaptiveLearningPage() {
  const { pushToast, subscribe } = useRealtime();
  const [trustedCount, setTrustedCount] = useState(0);
  const [replayCount, setReplayCount] = useState(0);
  const [confirmedCount, setConfirmedCount] = useState(0);
  const [samples, setSamples] = useState<BufferSampleSummary[]>([]);
  const [adaptations, setAdaptations] = useState<AdaptationRecord[]>([]);
  const [openDrift, setOpenDrift] = useState<DriftEvent[]>([]);
  const [selectedDriftId, setSelectedDriftId] = useState('');
  const [maxDegradation, setMaxDegradation] = useState(1.45);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/adaptive');
      setTrustedCount(data.trustedCount ?? 0);
      setReplayCount(data.replayCount ?? 0);
      setConfirmedCount(data.confirmedCount ?? 0);
      setSamples(data.recentBufferSamples ?? []);
      setAdaptations(data.adaptations ?? []);
      setOpenDrift(data.driftEventsOpen ?? []);
      if (data.driftEventsOpen?.[0] && !selectedDriftId) {
        setSelectedDriftId(data.driftEventsOpen[0].id);
      }
      setError(null);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  }, [selectedDriftId]);

  useEffect(() => {
    load();
    const u1 = subscribe('adaptation:completed', load);
    const u2 = subscribe('drift:detected', load);
    return () => {
      u1();
      u2();
    };
  }, [load, subscribe]);

  const handleRunAdaptation = async () => {
    setRunning(true);
    setError(null);
    try {
      const { data } = await api.post('/adaptive/run', {
        triggerDriftId: selectedDriftId || undefined,
        maxRetentionDegradation: maxDegradation,
      });
      await syncAdaptationToFirestore(data.adaptation);
      pushToast({
        tone: data.adaptation.result === 'promoted' ? 'success' : 'warning',
        title:
          data.adaptation.result === 'promoted'
            ? `Candidate ${data.adaptation.candidateVersion} promoted`
            : `Candidate ${data.adaptation.candidateVersion} rejected`,
        detail: data.adaptation.validationNotes,
      });
      await load();
    } catch (err) {
      setError(extractErrorMessage(err, 'Adaptation failed.'));
    } finally {
      setRunning(false);
    }
  };

  const handleConfirmSample = async (id: string, confirmed: boolean) => {
    try {
      await api.patch(`/adaptive/buffer/${id}/confirm`, { confirmed });
      await load();
    } catch (err) {
      pushToast({ tone: 'danger', title: 'Update failed', detail: extractErrorMessage(err) });
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Adaptive Learning & Replay Memory"
        description="Selective drift-gated fine-tuning combining a conservative trusted transaction buffer with historical replay memory and holdout validation."
      />

      <NoticeStrip tone="warning">
        <strong>Trust mechanism limitation:</strong> Incoming transactions are never blindly added to
        training. Without delayed ground-truth fraud labels, low reconstruction error (≤ 0.65×
        threshold) cannot guarantee absence of stealthy, gradual anomalies. Analysts should lock
        verified records below when ground truth becomes available.
      </NoticeStrip>

      {error && <NoticeStrip tone="danger">{error}</NoticeStrip>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricBlock label="Trusted Buffer" value={trustedCount} meta="≤ 0.65× threshold policy" tone="cobalt" />
        <MetricBlock label="Replay Memory" value={replayCount} meta="Anti-forgetting reservoir" />
        <MetricBlock label="Analyst Confirmed" value={confirmedCount} meta="Locked verified samples" tone="green" />
        <MetricBlock label="Adaptations Logged" value={adaptations.length} meta={`${openDrift.length} open drift triggers`} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Panel title="Selective Fine-Tuning Control" className="lg:col-span-5">
          <div className="space-y-4 text-xs">
            <div>
              <label className="block text-[#475569] mb-1">Trigger drift event (optional)</label>
              <select
                value={selectedDriftId}
                onChange={(e) => setSelectedDriftId(e.target.value)}
                className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded bg-white"
              >
                <option value="">Manual adaptation run</option>
                {openDrift.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.detector} — {d.target} ({d.statistic.toFixed(3)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[#475569] mb-1">
                Max replay loss degradation ratio (forgetting guardrail)
              </label>
              <input
                type="number"
                step={0.05}
                min={1.05}
                max={2.5}
                value={maxDegradation}
                onChange={(e) => setMaxDegradation(Number(e.target.value))}
                className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
              />
            </div>

            <PrimaryButton onClick={handleRunAdaptation} disabled={running || trustedCount < 10}>
              {running ? 'Fine-Tuning & Validating...' : 'Train & Validate Candidate Model'}
            </PrimaryButton>
          </div>
        </Panel>

        <Panel title="Adaptation History" className="lg:col-span-7">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                  <th className="py-2 text-left font-medium">Base → Candidate</th>
                  <th className="py-2 text-right font-medium">Replay Loss</th>
                  <th className="py-2 text-right font-medium">Threshold</th>
                  <th className="py-2 text-left font-medium pl-4">Decision</th>
                  <th className="py-2 text-right font-medium">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {adaptations.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-[#64748B]">
                      No candidate adaptation runs recorded yet.
                    </td>
                  </tr>
                ) : (
                  adaptations.map((a) => (
                    <tr key={a.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-2.5 font-mono text-[#0F172A]">
                        {a.baseVersion} → {a.candidateVersion}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-[#334155]">
                        {a.beforeReplayLoss.toFixed(3)} → {a.afterReplayLoss.toFixed(3)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-[#334155]">
                        {a.beforeThreshold.toFixed(3)} → {a.afterThreshold.toFixed(3)}
                      </td>
                      <td
                        className={`py-2.5 pl-4 font-semibold capitalize ${
                          a.result === 'promoted' ? 'text-[#15803D]' : 'text-[#B91C1C]'
                        }`}
                      >
                        {a.result}
                      </td>
                      <td className="py-2.5 text-right font-mono text-[#64748B]">
                        {formatDateTime(a.createdAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>

      <Panel
        title="Trusted & Replay Buffer Samples"
        subtitle="Inspect safe sample selection reasons and optionally lock analyst-verified rows"
      >
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                <th className="py-2 text-left font-medium">Transaction</th>
                <th className="py-2 text-left font-medium">Tier</th>
                <th className="py-2 text-right font-medium">Error</th>
                <th className="py-2 text-left font-medium pl-4">Selection Policy</th>
                <th className="py-2 text-right font-medium">Analyst Lock</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {samples.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-[#64748B]">
                    Buffer samples populate after dataset preprocessing and real-time scoring.
                  </td>
                </tr>
              ) : (
                samples.slice(0, 15).map((s) => (
                  <tr key={s.id} className="hover:bg-[#F8FAFC]">
                    <td className="py-2.5 font-mono text-[#0F172A]">{s.transactionId}</td>
                    <td className="py-2.5 capitalize text-[#334155]">{s.tier}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums">{s.reconstructionError.toFixed(4)}</td>
                    <td className="py-2.5 pl-4 text-[#475569]">{s.selectionReason}</td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => handleConfirmSample(s.id, !s.confirmedByAnalyst)}
                        className={`text-xs font-medium hover:underline cursor-pointer ${
                          s.confirmedByAnalyst ? 'text-[#15803D]' : 'text-[#2563EB]'
                        }`}
                      >
                        {s.confirmedByAnalyst ? 'Confirmed' : 'Verify'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
