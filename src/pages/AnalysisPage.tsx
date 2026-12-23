import React, { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api, extractErrorMessage } from '../lib/api.ts';
import type { PageRoute, PredictionResult } from '../lib/types.ts';
import {
  MetricBlock,
  NoticeStrip,
  PageHeader,
  Panel,
  PrimaryButton,
  RiskLabel,
} from '../components/UiPrimitives.tsx';

export function AnalysisPage({ onNavigate }: { onNavigate: (r: PageRoute) => void }) {
  const [form, setForm] = useState({
    id: 'LIVE-CHECK-01',
    step: 185,
    type: 'TRANSFER',
    amount: 45000,
    oldbalanceOrg: 46000,
    newbalanceOrig: 0,
    oldbalanceDest: 0,
    newbalanceDest: 12000,
  });
  const [result, setResult] = useState<PredictionResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAnalyze = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const { data } = await api.post('/predict/single', form);
      setResult(data.prediction);
    } catch (err) {
      setError(extractErrorMessage(err, 'Train a self-supervised model first.'));
    } finally {
      setLoading(false);
    }
  };

  const loadPreset = (preset: 'normal' | 'drain') => {
    if (preset === 'normal') {
      setForm({
        id: 'TEST-NORMAL-01',
        step: 140,
        type: 'PAYMENT',
        amount: 215.5,
        oldbalanceOrg: 12500,
        newbalanceOrig: 12284.5,
        oldbalanceDest: 5400,
        newbalanceDest: 5615.5,
      });
    } else {
      setForm({
        id: 'TEST-DRAIN-99',
        step: 220,
        type: 'TRANSFER',
        amount: 98500,
        oldbalanceOrg: 98500,
        newbalanceOrig: 0,
        oldbalanceDest: 0,
        newbalanceDest: 14000,
      });
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Single Transaction Analysis"
        description="Submit an incoming transaction to the active self-supervised model and inspect per-feature masked reconstruction errors."
        actions={
          <>
            <PrimaryButton variant="secondary" onClick={() => loadPreset('normal')}>
              Load Typical Payment
            </PrimaryButton>
            <PrimaryButton variant="secondary" onClick={() => loadPreset('drain')}>
              Load Suspicious Transfer
            </PrimaryButton>
          </>
        }
      />

      <NoticeStrip tone="info">
        <strong>Methodological note:</strong> Reconstruction error measures how poorly the Masked
        Autoencoder predicts masked transaction attributes from surrounding context. It is{' '}
        <strong>not</strong> a calibrated fraud probability.
      </NoticeStrip>

      {error && (
        <NoticeStrip tone="danger">
          {error}{' '}
          <button type="button" onClick={() => onNavigate('anomaly-detection')} className="underline font-medium">
            Open Anomaly Detection
          </button>
        </NoticeStrip>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Panel title="Transaction Input Payload" className="lg:col-span-5">
          <form onSubmit={handleAnalyze} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#475569] mb-1">Reference ID</label>
                <input
                  type="text"
                  value={form.id}
                  onChange={(e) => setForm({ ...form, id: e.target.value })}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
                />
              </div>
              <div>
                <label className="block text-[#475569] mb-1">Time Step</label>
                <input
                  type="number"
                  value={form.step}
                  onChange={(e) => setForm({ ...form, step: Number(e.target.value) })}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#475569] mb-1">Type</label>
                <select
                  value={form.type}
                  onChange={(e) => setForm({ ...form, type: e.target.value })}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded bg-white"
                >
                  {['PAYMENT', 'CASH_IN', 'DEBIT', 'TRANSFER', 'CASH_OUT'].map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[#475569] mb-1">Amount (USD)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: Number(e.target.value) })}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#475569] mb-1">Origin Old Balance</label>
                <input
                  type="number"
                  value={form.oldbalanceOrg}
                  onChange={(e) => setForm({ ...form, oldbalanceOrg: Number(e.target.value) })}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
                />
              </div>
              <div>
                <label className="block text-[#475569] mb-1">Origin New Balance</label>
                <input
                  type="number"
                  value={form.newbalanceOrig}
                  onChange={(e) => setForm({ ...form, newbalanceOrig: Number(e.target.value) })}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#475569] mb-1">Dest Old Balance</label>
                <input
                  type="number"
                  value={form.oldbalanceDest}
                  onChange={(e) => setForm({ ...form, oldbalanceDest: Number(e.target.value) })}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
                />
              </div>
              <div>
                <label className="block text-[#475569] mb-1">Dest New Balance</label>
                <input
                  type="number"
                  value={form.newbalanceDest}
                  onChange={(e) => setForm({ ...form, newbalanceDest: Number(e.target.value) })}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded font-mono"
                />
              </div>
            </div>

            <div className="pt-2">
              <PrimaryButton type="submit" disabled={loading}>
                {loading ? 'Analyzing...' : 'Run Anomaly Analysis'}
              </PrimaryButton>
            </div>
          </form>
        </Panel>

        <Panel
          title="Prediction Output & Feature Error Attribution"
          subtitle="Squared reconstruction error across masked feature folds"
          className="lg:col-span-7"
        >
          {result ? (
            <div className="space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <MetricBlock label="Recon Error (MSE)" value={result.reconstructionError.toFixed(4)} />
                <MetricBlock
                  label="Anomaly Score"
                  value={`${result.anomalyScore.toFixed(2)}x`}
                  meta={`thr = ${result.threshold.toFixed(4)}`}
                  tone={result.flagged ? 'crimson' : 'green'}
                />
                <div className="bg-white border border-[#E2E8F0] rounded-lg p-4">
                  <div className="text-xs font-medium text-[#64748B]">Risk Category</div>
                  <div className="mt-2 text-lg">
                    <RiskLabel level={result.riskLevel} />
                  </div>
                  <div className="mt-1 text-xs text-[#64748B]">
                    {result.flagged ? 'Alert generated' : 'No alert triggered'}
                  </div>
                </div>
                <MetricBlock label="Inference Latency" value={`${result.latencyMs.toFixed(2)} ms`} meta={result.modelVersion} />
              </div>

              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={result.featureErrors.slice(0, 8)}
                    layout="vertical"
                    margin={{ top: 4, right: 16, left: 32, bottom: 0 }}
                  >
                    <CartesianGrid stroke="#E2E8F0" strokeDasharray="3 3" horizontal={false} />
                    <XAxis type="number" tick={{ fontSize: 11, fill: '#64748B' }} />
                    <YAxis type="category" dataKey="feature" width={115} tick={{ fontSize: 10, fill: '#334155' }} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', fontSize: '12px' }}
                    />
                    <Bar dataKey="error" name="Squared Error" fill={result.flagged ? '#DC2626' : '#2563EB'} radius={[0, 3, 3, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          ) : (
            <div className="py-16 text-center text-sm text-[#64748B]">
              Submit a transaction payload to view its reconstruction error, calibrated anomaly score, and top contributing features.
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
