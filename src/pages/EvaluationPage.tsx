import React, { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api, extractErrorMessage } from '../lib/api.ts';
import { syncEvaluationToFirestore } from '../lib/firebase.ts';
import type { DriftScenario, EvaluationRun } from '../lib/types.ts';
import { useRealtime } from '../context/RealtimeContext.tsx';
import {
  NoticeStrip,
  PageHeader,
  Panel,
  PrimaryButton,
  formatDateTime,
} from '../components/UiPrimitives.tsx';

export function EvaluationPage() {
  const { pushToast } = useRealtime();
  const [runs, setRuns] = useState<EvaluationRun[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scenario, setScenario] = useState<DriftScenario>('abrupt');
  const [useActiveDataset, setUseActiveDataset] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/evaluations');
      setRuns(data.evaluations ?? []);
      if (data.evaluations?.[0] && !selectedId) {
        setSelectedId(data.evaluations[0].id);
      }
      setError(null);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  }, [selectedId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleRun = async () => {
    setRunning(true);
    setError(null);
    try {
      const { data } = await api.post('/evaluations/run', { scenario, useActiveDataset });
      await syncEvaluationToFirestore(data.evaluation);
      setSelectedId(data.evaluation.id);
      pushToast({
        tone: 'success',
        title: '5-algorithm benchmark completed',
        detail: `${data.evaluation.labeledSamplesEvaluated} labelled test rows evaluated`,
      });
      await load();
    } catch (err) {
      setError(extractErrorMessage(err, 'Benchmark failed.'));
    } finally {
      setRunning(false);
    }
  };

  const activeRun = runs.find((r) => r.id === selectedId) ?? runs[0] ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Model Evaluation & Research Analysis"
        description="Run live, reproducible benchmarks comparing Isolation Forest, Standard AE, Static MAE, MAE + Drift Monitoring, and the Complete Adaptive Framework."
      />

      <NoticeStrip tone="info">
        Every metric below is computed directly from real backend model runs on chronological test
        splits. Fraud labels are strictly excluded from self-supervised training and used only for
        offline metric computation. Synthetic controlled-drift benchmarks are always explicitly labelled.
      </NoticeStrip>

      {error && <NoticeStrip tone="danger">{error}</NoticeStrip>}

      <Panel title="Run Benchmark Experiment">
        <div className="flex flex-col sm:flex-row sm:items-end gap-4 text-xs">
          <div className="flex-1 max-w-xs">
            <label className="block text-[#475569] mb-1">Experimental scenario</label>
            <select
              value={scenario}
              onChange={(e) => setScenario(e.target.value as DriftScenario)}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded-md bg-white"
            >
              <option value="stable">Stable transaction behaviour</option>
              <option value="abrupt">Abrupt concept drift</option>
              <option value="gradual">Gradual concept drift</option>
              <option value="recurring">Recurring concept drift</option>
              <option value="anomalies_during_drift">Anomalies during drift</option>
            </select>
          </div>

          <label className="flex items-center gap-2 pb-2 text-[#334155] cursor-pointer">
            <input
              type="checkbox"
              checked={useActiveDataset}
              onChange={(e) => setUseActiveDataset(e.target.checked)}
              className="rounded border-[#CBD5E1]"
            />
            Use currently uploaded dataset (if labelled)
          </label>

          <PrimaryButton onClick={handleRun} disabled={running}>
            {running ? 'Running 5 Algorithms...' : 'Execute Benchmark Suite'}
          </PrimaryButton>
        </div>
      </Panel>

      {activeRun ? (
        <>
          <Panel
            title={activeRun.experimentName}
            subtitle={`${activeRun.datasetName} · Source: ${activeRun.sourceType.toUpperCase()} · Controlled drift: ${activeRun.isControlledDrift ? 'Yes' : 'No'} · ${activeRun.labeledSamplesEvaluated} test rows (${activeRun.positiveLabels} positive)`}
          >
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                    <th className="py-2 text-left font-medium">Algorithm</th>
                    <th className="py-2 text-right font-medium">Precision</th>
                    <th className="py-2 text-right font-medium">Recall</th>
                    <th className="py-2 text-right font-medium">F1</th>
                    <th className="py-2 text-right font-medium">PR-AUC</th>
                    <th className="py-2 text-right font-medium">FPR</th>
                    <th className="py-2 text-right font-medium">Pre-Drift F1</th>
                    <th className="py-2 text-right font-medium">Post-Drift F1</th>
                    <th className="py-2 text-right font-medium">Latency (ms)</th>
                    <th className="py-2 text-right font-medium">Drift / Adapt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {activeRun.results.map((m) => (
                    <tr key={m.modelKey} className="hover:bg-[#F8FAFC]">
                      <td className="py-2.5 font-medium text-[#0F172A]">{m.modelName}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{m.precision.toFixed(3)}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{m.recall.toFixed(3)}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums font-semibold text-[#1D4ED8]">{m.f1.toFixed(3)}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{m.prAuc.toFixed(3)}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{m.fpr.toFixed(3)}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-[#475569]">{m.preDriftF1.toFixed(3)}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-[#475569]">{m.postDriftF1.toFixed(3)}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{m.latencyMs.toFixed(2)}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-[#64748B]">
                        {m.driftDetections} / {m.adaptationsCount}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-[11px] text-[#64748B]">{activeRun.notes}</p>
          </Panel>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            <Panel title="Overall Detection Metrics Comparison">
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={activeRun.results} margin={{ top: 8, right: 12, left: -16, bottom: 20 }}>
                    <CartesianGrid stroke="#E2E8F0" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="modelName" tick={{ fontSize: 10, fill: '#334155' }} interval={0} angle={-12} textAnchor="end" />
                    <YAxis domain={[0, 1]} tick={{ fontSize: 11, fill: '#64748B' }} />
                    <Tooltip contentStyle={{ backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', fontSize: '12px' }} />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Bar dataKey="precision" name="Precision" fill="#64748B" />
                    <Bar dataKey="recall" name="Recall" fill="#D97706" />
                    <Bar dataKey="f1" name="F1" fill="#2563EB" />
                    <Bar dataKey="prAuc" name="PR-AUC" fill="#16A34A" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Panel>

            <Panel title="Pre-Drift vs. Post-Drift F1 Score">
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={activeRun.results} margin={{ top: 8, right: 12, left: -16, bottom: 20 }}>
                    <CartesianGrid stroke="#E2E8F0" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="modelName" tick={{ fontSize: 10, fill: '#334155' }} interval={0} angle={-12} textAnchor="end" />
                    <YAxis domain={[0, 1]} tick={{ fontSize: 11, fill: '#64748B' }} />
                    <Tooltip contentStyle={{ backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', fontSize: '12px' }} />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Bar dataKey="preDriftF1" name="Pre-Drift F1" fill="#94A3B8" />
                    <Bar dataKey="postDriftF1" name="Post-Drift F1" fill="#2563EB" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Panel>
          </div>
        </>
      ) : (
        <Panel title="Experiment Results">
          <div className="py-12 text-center text-sm text-[#64748B]">
            Run the benchmark suite above to compute real comparison metrics across all five algorithms.
          </div>
        </Panel>
      )}

      {runs.length > 1 && (
        <Panel title="Experiment History">
          <div className="divide-y divide-[#F1F5F9] text-xs">
            {runs.map((r) => (
              <div
                key={r.id}
                onClick={() => setSelectedId(r.id)}
                className={`py-2.5 px-2 flex items-center justify-between cursor-pointer rounded ${
                  activeRun?.id === r.id ? 'bg-[#EFF6FF]' : 'hover:bg-[#F8FAFC]'
                }`}
              >
                <span className="font-medium text-[#0F172A]">{r.experimentName}</span>
                <span className="font-mono text-[#64748B]">
                  {r.sourceType} · {formatDateTime(r.createdAt)}
                </span>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}
