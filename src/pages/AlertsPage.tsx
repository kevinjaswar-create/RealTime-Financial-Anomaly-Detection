import React, { useCallback, useEffect, useState } from 'react';
import { api, extractErrorMessage } from '../lib/api.ts';
import { syncAlertToFirestore } from '../lib/firebase.ts';
import type { AlertItem, AlertStatus } from '../lib/types.ts';
import { useRealtime } from '../context/RealtimeContext.tsx';
import {
  AlertStatusLabel,
  NoticeStrip,
  PageHeader,
  Panel,
  PrimaryButton,
  RiskLabel,
  formatCurrency,
  formatDateTime,
} from '../components/UiPrimitives.tsx';

export function AlertsPage() {
  const { pushToast, subscribe } = useRealtime();
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [riskFilter, setRiskFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selected, setSelected] = useState<AlertItem | null>(null);
  const [nextStatus, setNextStatus] = useState<AlertStatus>('Investigating');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/alerts', {
        params: { risk: riskFilter, status: statusFilter },
      });
      setAlerts(data.alerts ?? []);
      setError(null);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  }, [riskFilter, statusFilter]);

  useEffect(() => {
    load();
    const u1 = subscribe('alert:created', (payload) => {
      syncAlertToFirestore(payload as AlertItem);
      load();
    });
    const u2 = subscribe('alert:updated', load);
    return () => {
      u1();
      u2();
    };
  }, [load, subscribe]);

  const handleSelect = (a: AlertItem) => {
    setSelected(a);
    setNextStatus(a.status);
    setNotes(a.reviewNotes || '');
  };

  const handleSave = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      const { data } = await api.patch(`/alerts/${selected.id}`, {
        status: nextStatus,
        reviewNotes: notes,
      });
      await syncAlertToFirestore(data.alert);
      setSelected(data.alert);
      pushToast({ tone: 'success', title: `Alert ${data.alert.transactionId} updated`, detail: nextStatus });
      await load();
    } catch (err) {
      pushToast({ tone: 'danger', title: 'Update failed', detail: extractErrorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Risk Assessment & Alert Management"
        description="Prioritize High and Critical anomalies, document analyst investigation notes, and record final disposition status."
      />

      {error && <NoticeStrip tone="danger">{error}</NoticeStrip>}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <Panel className="xl:col-span-8">
          <div className="flex flex-wrap items-center gap-3 mb-4 text-xs">
            <select
              value={riskFilter}
              onChange={(e) => setRiskFilter(e.target.value)}
              className="px-2.5 py-1.5 border border-[#CBD5E1] rounded bg-white"
            >
              <option value="all">All Risk Tiers</option>
              <option value="Critical">Critical</option>
              <option value="High">High</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 border border-[#CBD5E1] rounded bg-white"
            >
              <option value="all">All Statuses</option>
              {['Open', 'Investigating', 'Confirmed Fraud', 'False Positive', 'Dismissed'].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <span className="text-[#64748B] ml-auto tabular-nums">{alerts.length} alerts</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                  <th className="py-2 text-left font-medium">Transaction</th>
                  <th className="py-2 text-left font-medium">Type</th>
                  <th className="py-2 text-right font-medium">Amount</th>
                  <th className="py-2 text-right font-medium">Score</th>
                  <th className="py-2 text-left font-medium pl-4">Risk</th>
                  <th className="py-2 text-left font-medium">Status</th>
                  <th className="py-2 text-right font-medium">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {alerts.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-[#64748B]">
                      No alerts match the selected filters.
                    </td>
                  </tr>
                ) : (
                  alerts.map((a) => (
                    <tr
                      key={a.id}
                      onClick={() => handleSelect(a)}
                      className={`cursor-pointer ${
                        selected?.id === a.id ? 'bg-[#EFF6FF]' : 'hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <td className="py-2.5 font-mono text-[#0F172A]">{a.transactionId}</td>
                      <td className="py-2.5 text-[#334155]">{a.type}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{formatCurrency(a.amount)}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{a.anomalyScore.toFixed(2)}x</td>
                      <td className="py-2.5 pl-4">
                        <RiskLabel level={a.riskLevel} />
                      </td>
                      <td className="py-2.5">
                        <AlertStatusLabel status={a.status} />
                      </td>
                      <td className="py-2.5 text-right font-mono text-[#64748B]">{formatDateTime(a.createdAt)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel title="Analyst Review" className="xl:col-span-4">
          {selected ? (
            <div className="space-y-4 text-xs">
              <div className="space-y-1.5 pb-3 border-b border-[#E2E8F0]">
                <div className="font-mono font-semibold text-sm text-[#0F172A]">{selected.transactionId}</div>
                <div className="text-[#475569]">
                  {selected.type} · {formatCurrency(selected.amount)} · Model {selected.modelVersion}
                </div>
                <div className="text-[#475569] tabular-nums">
                  Error {selected.reconstructionError.toFixed(4)} ({selected.anomalyScore.toFixed(2)}× threshold)
                </div>
              </div>

              <div>
                <label className="block text-[#475569] mb-1">Review status</label>
                <select
                  value={nextStatus}
                  onChange={(e) => setNextStatus(e.target.value as AlertStatus)}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded bg-white"
                >
                  {['Open', 'Investigating', 'Confirmed Fraud', 'False Positive', 'Dismissed'].map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[#475569] mb-1">Investigation notes</label>
                <textarea
                  rows={4}
                  maxLength={1000}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-2.5 py-2 border border-[#CBD5E1] rounded resize-none"
                  placeholder="Document rationale, verification checks, or false-positive evidence..."
                />
              </div>

              <PrimaryButton onClick={handleSave} disabled={saving}>
                {saving ? 'Saving...' : 'Save Disposition'}
              </PrimaryButton>
            </div>
          ) : (
            <div className="py-12 text-center text-xs text-[#64748B]">
              Select an alert row to review details and record disposition.
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
