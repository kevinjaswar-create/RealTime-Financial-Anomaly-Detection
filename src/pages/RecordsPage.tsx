import React, { useCallback, useEffect, useState } from 'react';
import { api, extractErrorMessage } from '../lib/api.ts';
import type { PageRoute, PredictionResult } from '../lib/types.ts';
import {
  EmptyState,
  NoticeStrip,
  PageHeader,
  Panel,
  PrimaryButton,
  RiskLabel,
  TableSkeleton,
  formatCurrency,
} from '../components/UiPrimitives.tsx';

interface RecordRow {
  id: string;
  step: number;
  split: string;
  amount: number;
  type: string;
  oldbalanceOrg: number;
  newbalanceOrig: number;
  oldbalanceDest: number;
  newbalanceDest: number;
  label?: number;
  prediction: PredictionResult | null;
}

export function RecordsPage({ onNavigate }: { onNavigate: (r: PageRoute) => void }) {
  const [items, setItems] = useState<RecordRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [split, setSplit] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await api.get('/transactions', {
        params: { split, search, page, pageSize: 25 },
      });
      setItems(data.items ?? []);
      setTotal(data.total ?? 0);
      setError(null);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [split, search, page]);

  useEffect(() => {
    load();
  }, [load]);

  const totalPages = Math.max(1, Math.ceil(total / 25));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Transaction Records"
        description="Chronologically ordered transaction records partitioned into training, validation, and testing splits."
      />

      {error && <NoticeStrip tone="danger">{error}</NoticeStrip>}

      {!loading && total === 0 && !search && split === 'all' ? (
        <EmptyState
          title="No transaction records found"
          description="Upload a CSV dataset or generate a synthetic benchmark dataset first."
          actionLabel="Upload Dataset"
          onAction={() => onNavigate('upload')}
        />
      ) : (
        <Panel>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-1 p-0.5 bg-[#F1F5F9] rounded-md w-fit">
              {['all', 'train', 'val', 'test'].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setSplit(s);
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded capitalize cursor-pointer ${
                    split === s ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#64748B]'
                  }`}
                >
                  {s === 'val' ? 'Validation' : s}
                </button>
              ))}
            </div>

            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search ID or type..."
              className="px-3 py-1.5 text-xs border border-[#CBD5E1] rounded-md w-full sm:w-64"
            />
          </div>

          {loading ? (
            <TableSkeleton rows={8} cols={7} />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                      <th className="py-2 text-left font-medium">Transaction ID</th>
                      <th className="py-2 text-right font-medium">Step</th>
                      <th className="py-2 text-left font-medium pl-4">Split</th>
                      <th className="py-2 text-left font-medium">Type</th>
                      <th className="py-2 text-right font-medium">Amount</th>
                      <th className="py-2 text-right font-medium">Orig Bal</th>
                      <th className="py-2 text-right font-medium">Score (x Thr)</th>
                      <th className="py-2 text-left font-medium pl-4">Risk</th>
                      <th className="py-2 text-right font-medium">Eval Label</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F1F5F9]">
                    {items.map((r) => (
                      <tr key={r.id} className="hover:bg-[#F8FAFC]">
                        <td className="py-2.5 font-mono text-[#0F172A]">{r.id}</td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-[#475569]">{r.step}</td>
                        <td className="py-2.5 pl-4 capitalize text-[#475569]">{r.split}</td>
                        <td className="py-2.5 text-[#334155]">{r.type}</td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-[#0F172A]">
                          {formatCurrency(r.amount)}
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-[#475569]">
                          {formatCurrency(r.oldbalanceOrg)}
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-[#0F172A]">
                          {r.prediction ? `${r.prediction.anomalyScore.toFixed(2)}x` : '—'}
                        </td>
                        <td className="py-2.5 pl-4">
                          {r.prediction ? <RiskLabel level={r.prediction.riskLevel} /> : <span className="text-[#94A3B8]">Unscored</span>}
                        </td>
                        <td className="py-2.5 text-right font-mono text-[#64748B]">
                          {r.label === undefined ? '—' : r.label === 1 ? 'Fraud (Eval)' : 'Normal'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mt-4 pt-3 border-t border-[#E2E8F0] flex items-center justify-between text-xs text-[#64748B]">
                <span className="tabular-nums">
                  Showing page {page} of {totalPages} ({total.toLocaleString()} total records)
                </span>
                <div className="flex items-center gap-2">
                  <PrimaryButton
                    variant="secondary"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </PrimaryButton>
                  <PrimaryButton
                    variant="secondary"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    Next
                  </PrimaryButton>
                </div>
              </div>
            </>
          )}
        </Panel>
      )}
    </div>
  );
}
