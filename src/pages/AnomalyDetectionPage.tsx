import React, { useCallback, useEffect, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api.ts';
import { syncModelToFirestore } from '../lib/firebase.ts';
import type { ModelSummary, PageRoute } from '../lib/types.ts';
import { useRealtime } from '../context/RealtimeContext.tsx';
import {
  MetricBlock,
  NoticeStrip,
  PageHeader,
  Panel,
  PrimaryButton,
  formatDateTime,
} from '../components/UiPrimitives.tsx';

export function AnomalyDetectionPage({ onNavigate }: { onNavigate: (r: PageRoute) => void }) {
  const { pushToast, trainingProgress, subscribe } = useRealtime();
  const [models, setModels] = useState<ModelSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [riskConfig, setRiskConfig] = useState({
    mediumMultiplier: 0.78,
    highMultiplier: 1.0,
    criticalMultiplier: 1.6,
  });
  const [trainForm, setTrainForm] = useState({
    algorithm: 'masked_autoencoder' as 'masked_autoencoder' | 'standard_autoencoder',
    hiddenDim: 16,
    latentDim: 8,
    maskRatio: 0.25,
    learningRate: 0.008,
    epochs: 24,
    calibrationMethod: 'quantile_95' as 'quantile_95' | 'quantile_99' | 'mad_3',
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [mRes, dRes] = await Promise.all([api.get('/models'), api.get('/dashboard')]);
      setModels(mRes.data.models ?? []);
      setActiveId(mRes.data.activeModelId ?? null);
      if (dRes.data.riskConfig) setRiskConfig(dRes.data.riskConfig);
      setError(null);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    load();
    const u1 = subscribe('model:updated', load);
    const u2 = subscribe('adaptation:completed', load);
    return () => {
      u1();
      u2();
    };
  }, [load, subscribe]);

  const handleTrain = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const { data } = await api.post('/models/train', trainForm);
      await syncModelToFirestore(data.model);
      pushToast({
        tone: 'success',
        title: `Trained ${data.model.version}`,
        detail: `Val MSE ${data.model.valLoss.toFixed(4)} · threshold ${data.model.threshold.toFixed(4)}`,
      });
      await load();
    } catch (err) {
      setError(extractErrorMessage(err, 'Model training failed. Upload or generate a dataset first.'));
    } finally {
      setLoading(false);
    }
  };

  const handleActivate = async (id: string) => {
    try {
      await api.post(`/models/${id}/activate`);
      await load();
      pushToast({ tone: 'info', title: 'Active model checkpoint updated' });
    } catch (err) {
      pushToast({ tone: 'danger', title: 'Activation failed', detail: extractErrorMessage(err) });
    }
  };

  const handleExport = async (model: ModelSummary) => {
    try {
      const { data } = await api.get(`/models/${model.id}/export`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${model.version}_weights.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      pushToast({ tone: 'danger', title: 'Export failed', detail: extractErrorMessage(err) });
    }
  };

  const handleSaveRisk = async () => {
    try {
      await api.patch('/config/risk', riskConfig);
      pushToast({ tone: 'success', title: 'Risk tier multipliers saved' });
    } catch (err) {
      pushToast({ tone: 'danger', title: 'Save failed', detail: extractErrorMessage(err) });
    }
  };

  const activeModel = models.find((m) => m.id === activeId) ?? models[0] ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Self-Supervised Model & Anomaly Detection"
        description="Configure and train the Encoder-Decoder Masked Autoencoder on unlabelled transaction features, calibrate reconstruction-error thresholds, and manage model versions."
        actions={
          <PrimaryButton variant="secondary" onClick={() => onNavigate('dashboard')}>
            View Live Stream
          </PrimaryButton>
        }
      />

      <NoticeStrip tone="info">
        Self-supervised training masks input features at random and minimizes MSE strictly on the
        masked positions. Fraud labels are never accessed during training or threshold calibration.
      </NoticeStrip>

      {error && <NoticeStrip tone="danger">{error}</NoticeStrip>}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Panel title="Train New Checkpoint" className="lg:col-span-5">
          <form onSubmit={handleTrain} className="space-y-3 text-xs">
            <div>
              <label className="block text-[#475569] mb-1">Architecture</label>
              <select
                value={trainForm.algorithm}
                onChange={(e) =>
                  setTrainForm({
                    ...trainForm,
                    algorithm: e.target.value as 'masked_autoencoder' | 'standard_autoencoder',
                  })
                }
                className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded bg-white"
              >
                <option value="masked_autoencoder">Masked Autoencoder (Proposed SSL)</option>
                <option value="standard_autoencoder">Standard Autoencoder (Baseline)</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#475569] mb-1">Hidden Dim</label>
                <input
                  type="number"
                  min={6}
                  max={48}
                  value={trainForm.hiddenDim}
                  onChange={(e) => setTrainForm({ ...trainForm, hiddenDim: Number(e.target.value) })}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
                />
              </div>
              <div>
                <label className="block text-[#475569] mb-1">Latent Dim</label>
                <input
                  type="number"
                  min={3}
                  max={24}
                  value={trainForm.latentDim}
                  onChange={(e) => setTrainForm({ ...trainForm, latentDim: Number(e.target.value) })}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#475569] mb-1">Mask Ratio</label>
                <input
                  type="number"
                  min={0.1}
                  max={0.6}
                  step={0.05}
                  disabled={trainForm.algorithm === 'standard_autoencoder'}
                  value={trainForm.maskRatio}
                  onChange={(e) => setTrainForm({ ...trainForm, maskRatio: Number(e.target.value) })}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono disabled:bg-[#F1F5F9]"
                />
              </div>
              <div>
                <label className="block text-[#475569] mb-1">Epochs</label>
                <input
                  type="number"
                  min={5}
                  max={60}
                  value={trainForm.epochs}
                  onChange={(e) => setTrainForm({ ...trainForm, epochs: Number(e.target.value) })}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#475569] mb-1">Learning Rate</label>
                <input
                  type="number"
                  min={0.0005}
                  max={0.05}
                  step={0.0005}
                  value={trainForm.learningRate}
                  onChange={(e) => setTrainForm({ ...trainForm, learningRate: Number(e.target.value) })}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
                />
              </div>
              <div>
                <label className="block text-[#475569] mb-1">Threshold Calibration</label>
                <select
                  value={trainForm.calibrationMethod}
                  onChange={(e) =>
                    setTrainForm({
                      ...trainForm,
                      calibrationMethod: e.target.value as 'quantile_95' | 'quantile_99' | 'mad_3',
                    })
                  }
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded bg-white"
                >
                  <option value="quantile_95">95th Percentile (Val)</option>
                  <option value="quantile_99">99th Percentile (Val)</option>
                  <option value="mad_3">Median + 3×MAD (Val)</option>
                </select>
              </div>
            </div>

            {trainingProgress && (
              <div className="pt-1">
                <div className="flex justify-between text-[11px] font-mono text-[#1D4ED8] mb-1">
                  <span>Epoch {trainingProgress.epoch}/{trainingProgress.totalEpochs}</span>
                  <span>Val Loss {trainingProgress.valLoss.toFixed(4)}</span>
                </div>
                <div className="h-1.5 bg-[#E2E8F0] rounded overflow-hidden">
                  <div
                    className="h-full bg-[#2563EB]"
                    style={{ width: `${(trainingProgress.epoch / trainingProgress.totalEpochs) * 100}%` }}
                  />
                </div>
              </div>
            )}

            <div className="pt-1">
              <PrimaryButton type="submit" disabled={loading}>
                {loading ? 'Training...' : 'Start SSL Training'}
              </PrimaryButton>
            </div>
          </form>
        </Panel>

        <Panel
          title={activeModel ? `Reconstruction Loss Curve (${activeModel.version})` : 'Reconstruction Loss Curve'}
          subtitle="Training masked MSE vs. validation reconstruction MSE"
          className="lg:col-span-7"
        >
          {activeModel ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <MetricBlock label="Train Loss" value={activeModel.trainLoss.toFixed(4)} />
                <MetricBlock label="Val Loss" value={activeModel.valLoss.toFixed(4)} />
                <MetricBlock label="Threshold" value={activeModel.threshold.toFixed(4)} tone="cobalt" />
                <MetricBlock label="Val P99" value={activeModel.valErrorStats.p99.toFixed(4)} />
              </div>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={activeModel.lossHistory} margin={{ top: 6, right: 12, left: -12, bottom: 0 }}>
                    <CartesianGrid stroke="#E2E8F0" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="epoch" tick={{ fontSize: 11, fill: '#64748B' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748B' }} />
                    <Tooltip contentStyle={{ backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', fontSize: '12px' }} />
                    <Line type="monotone" dataKey="trainLoss" name="Train MSE" stroke="#2563EB" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="valLoss" name="Val MSE" stroke="#D97706" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          ) : (
            <div className="py-16 text-center text-sm text-[#64748B]">
              Train a Masked Autoencoder checkpoint to inspect its convergence curve.
            </div>
          )}
        </Panel>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Panel title="Model Version Registry" className="lg:col-span-8">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                  <th className="py-2 text-left font-medium">Version</th>
                  <th className="py-2 text-left font-medium">Algorithm</th>
                  <th className="py-2 text-right font-medium">Mask</th>
                  <th className="py-2 text-right font-medium">Val MSE</th>
                  <th className="py-2 text-right font-medium">Threshold</th>
                  <th className="py-2 text-left font-medium pl-4">Status</th>
                  <th className="py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {models.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-[#64748B]">
                      No saved model checkpoints yet.
                    </td>
                  </tr>
                ) : (
                  models.map((m) => (
                    <tr key={m.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-2.5 font-mono font-medium text-[#0F172A]">{m.version}</td>
                      <td className="py-2.5 text-[#334155]">
                        {m.algorithm === 'masked_autoencoder' ? 'Masked AE' : 'Standard AE'}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{(m.maskRatio * 100).toFixed(0)}%</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{m.valLoss.toFixed(4)}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{m.threshold.toFixed(4)}</td>
                      <td className="py-2.5 pl-4 capitalize font-medium text-[#334155]">{m.status}</td>
                      <td className="py-2.5 text-right whitespace-nowrap space-x-2">
                        {m.status !== 'active' && m.status !== 'rejected' && (
                          <button
                            type="button"
                            onClick={() => handleActivate(m.id)}
                            className="text-[#2563EB] hover:underline font-medium cursor-pointer"
                          >
                            Activate
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleExport(m)}
                          className="inline-flex items-center gap-1 text-[#475569] hover:text-[#0F172A] cursor-pointer"
                          title={`Download ${m.version} weights`}
                        >
                          <Download className="w-3.5 h-3.5" />
                          JSON
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {models[0] && (
            <div className="mt-3 text-[11px] text-[#64748B]">
              Latest checkpoint saved {formatDateTime(models[0].createdAt)} · Labels excluded during training.
            </div>
          )}
        </Panel>

        <Panel
          title="Risk Tier Multipliers"
          subtitle="Applied relative to the active calibrated threshold"
          className="lg:col-span-4"
        >
          <div className="space-y-3 text-xs">
            <div>
              <label className="block text-[#475569] mb-1">Medium (× threshold)</label>
              <input
                type="number"
                step={0.05}
                value={riskConfig.mediumMultiplier}
                onChange={(e) => setRiskConfig({ ...riskConfig, mediumMultiplier: Number(e.target.value) })}
                className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
              />
            </div>
            <div>
              <label className="block text-[#475569] mb-1">High / Alert Trigger (× threshold)</label>
              <input
                type="number"
                step={0.05}
                value={riskConfig.highMultiplier}
                onChange={(e) => setRiskConfig({ ...riskConfig, highMultiplier: Number(e.target.value) })}
                className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
              />
            </div>
            <div>
              <label className="block text-[#475569] mb-1">Critical (× threshold)</label>
              <input
                type="number"
                step={0.05}
                value={riskConfig.criticalMultiplier}
                onChange={(e) => setRiskConfig({ ...riskConfig, criticalMultiplier: Number(e.target.value) })}
                className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
              />
            </div>
            <PrimaryButton variant="secondary" onClick={handleSaveRisk}>
              Save Risk Thresholds
            </PrimaryButton>
          </div>
        </Panel>
      </div>
    </div>
  );
}
