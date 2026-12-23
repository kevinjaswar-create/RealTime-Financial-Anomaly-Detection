import React, { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api.ts';
import { useRealtime } from '../context/RealtimeContext.tsx';
import {
  NoticeStrip,
  PageHeader,
  Panel,
  PrimaryButton,
} from '../components/UiPrimitives.tsx';

interface PyScript {
  title: string;
  filename: string;
  content: string;
}

export function ReportsPage() {
  const { pushToast } = useRealtime();
  const [markdown, setMarkdown] = useState('');
  const [scripts, setScripts] = useState<Record<string, PyScript>>({});
  const [activeDoc, setActiveDoc] = useState<'report' | 'architecture' | 'api' | 'methodology' | 'python'>('report');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      api.get('/reports/export', { params: { format: 'markdown' } }),
      api.get('/reports/python'),
    ])
      .then(([rep, py]) => {
        setMarkdown(String(rep.data));
        setScripts(py.data.scripts ?? {});
      })
      .catch((err) => setError(extractErrorMessage(err)));
  }, []);

  const downloadFile = (filename: string, content: string, type = 'text/plain') => {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    pushToast({ tone: 'success', title: `Downloaded ${filename}` });
  };

  const handleExportJson = async () => {
    try {
      const { data } = await api.get('/reports/export', { params: { format: 'json' } });
      downloadFile('sentinelssl_evaluation_report.json', JSON.stringify(data, null, 2), 'application/json');
    } catch (err) {
      pushToast({ tone: 'danger', title: 'Export failed', detail: extractErrorMessage(err) });
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Research Reports & Documentation"
        description="Export verified experimental summaries, inspect technical system documentation, and download Python / PyTorch / FastAPI reference scripts."
        actions={
          <>
            <PrimaryButton variant="secondary" onClick={handleExportJson}>
              Export JSON
            </PrimaryButton>
            <PrimaryButton
              onClick={() =>
                downloadFile('sentinelssl_research_report.md', markdown, 'text/markdown')
              }
            >
              Export Markdown Report
            </PrimaryButton>
          </>
        }
      />

      {error && <NoticeStrip tone="danger">{error}</NoticeStrip>}

      <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F1F5F9] rounded-md w-fit text-xs">
        {[
          { id: 'report', label: 'Evaluation Report' },
          { id: 'architecture', label: 'Architecture & DB' },
          { id: 'api', label: 'API Reference' },
          { id: 'methodology', label: 'Methodology & Limits' },
          { id: 'python', label: 'Python Scripts' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveDoc(t.id as typeof activeDoc)}
            className={`px-3 py-1.5 font-medium rounded cursor-pointer ${
              activeDoc === t.id ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#64748B]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {activeDoc === 'report' && (
        <Panel title="Generated Evaluation Summary">
          <pre className="text-xs font-mono text-[#1E293B] bg-[#F8FAFC] border border-[#E2E8F0] rounded p-4 overflow-x-auto whitespace-pre-wrap leading-relaxed">
            {markdown || 'Loading report...'}
          </pre>
        </Panel>
      )}

      {activeDoc === 'architecture' && (
        <Panel title="System Architecture & Database Schema">
          <div className="space-y-4 text-sm text-[#334155] leading-relaxed">
            <p>
              <strong>SentinelSSL</strong> pairs a React/TypeScript analytical frontend with an
              Express + WebSocket backend running genuine self-supervised learning, ADWIN/PSI drift
              detection, and baseline benchmarking algorithms in TypeScript (<code>Float64Array</code>
              dense layers).
            </p>
            <p>
              <strong>Hybrid Persistence Design:</strong> Durable metadata, RBAC user profiles,
              alerts, drift event logs, adaptation decisions, evaluation summaries, and audit trails
              mirror to <strong>Firebase Firestore</strong> with strict Eight Pillars security rules,
              while high-frequency numeric tensors and model checkpoints reside inside the server
              store to protect free-tier database write quotas.
            </p>
            <p>
              <strong>Firestore Collections:</strong> <code>admins</code>, <code>users</code>,{' '}
              <code>datasets</code>, <code>model_versions</code>, <code>alerts</code>,{' '}
              <code>drift_events</code>, <code>adaptations</code>, <code>evaluations</code>,{' '}
              <code>audit_logs</code>.
            </p>
          </div>
        </Panel>
      )}

      {activeDoc === 'api' && (
        <Panel title="REST & WebSocket Endpoints">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                  <th className="py-2 text-left font-medium">Method / Path</th>
                  <th className="py-2 text-left font-medium">Role</th>
                  <th className="py-2 text-left font-medium">Purpose</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9] font-mono">
                {[
                  ['POST /api/auth/register · /login', 'Public', 'scrypt password registration and login'],
                  ['POST /api/datasets/inspect · /upload', 'Analyst/Admin', 'CSV schema inspection and chronological fit'],
                  ['POST /api/datasets/synthetic', 'Analyst/Admin', 'Controlled-drift synthetic PaySim benchmark'],
                  ['POST /api/models/train', 'Analyst/Admin', 'Train Masked Autoencoder (no fraud labels)'],
                  ['POST /api/predict/single · /batch', 'Analyst/Admin', 'Real-time reconstruction scoring & alerts'],
                  ['POST /api/stream/start · /stop', 'Analyst/Admin', 'Server-pushed WebSocket transaction stream'],
                  ['GET /api/drift · PATCH /api/drift/config', 'Authenticated', 'ADWIN + PSI monitoring and configuration'],
                  ['POST /api/adaptive/run', 'Analyst/Admin', 'Selective candidate fine-tuning & validation'],
                  ['GET /api/alerts · PATCH /api/alerts/:id', 'Analyst/Admin', 'Alert triage queue and disposition updates'],
                  ['POST /api/evaluations/run', 'Analyst/Admin', '5-algorithm benchmark evaluation suite'],
                  ['WS /ws?token=...', 'Authenticated', 'Idempotent real-time events push stream'],
                ].map(([ep, role, desc]) => (
                  <tr key={ep}>
                    <td className="py-2 text-[#0F172A]">{ep}</td>
                    <td className="py-2 font-sans text-[#475569]">{role}</td>
                    <td className="py-2 font-sans text-[#334155]">{desc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {activeDoc === 'methodology' && (
        <Panel title="Methodology, Dataset Roles & Known Limitations">
          <div className="space-y-4 text-sm text-[#334155] leading-relaxed">
            <p>
              <strong>Dataset Suitability:</strong> PaySim serves as the primary schema for
              chronological stream experiments (balances, transaction types, step index); ULB Credit
              Card Fraud suits imbalanced PR-AUC/F1 comparisons; IEEE-CIS stresses high-dimensional
              missing-value imputation.
            </p>
            <p>
              <strong>Zero Data Leakage:</strong> Preprocessing statistics (median, mean, std, top
              categorical levels) are computed strictly on the earliest 50% chronological{' '}
              <em>Train</em> split. Thresholds are calibrated on the subsequent 15% <em>Validation</em>{' '}
              split. Fraud labels are strictly excluded from self-supervised training.
            </p>
            <p>
              <strong>Honest Limitations:</strong> (1) Reconstruction error is not a calibrated
              fraud probability. (2) Without delayed ground-truth labels, a trusted buffer built on
              low reconstruction error cannot guarantee immunity to gradual, stealthy fraud. (3)
              Synthetic drift benchmarks validate pipeline mechanics separately from naturally
              occurring drift in institutional datasets.
            </p>
          </div>
        </Panel>
      )}

      {activeDoc === 'python' && (
        <div className="space-y-4">
          <NoticeStrip tone="info">
            These companion Python scripts mirror the live TypeScript ML engine so you can reproduce
            experiments offline in PyTorch, River, and FastAPI for academic or Jupyter submission.
          </NoticeStrip>
          {Object.entries(scripts).map(([key, sc]) => (
            <Panel
              key={key}
              title={sc.title}
              subtitle={sc.filename}
              action={
                <PrimaryButton
                  variant="secondary"
                  onClick={() => downloadFile(sc.filename, sc.content, 'text/x-python')}
                >
                  <span className="flex items-center gap-1.5">
                    <Download className="w-3.5 h-3.5" />
                    Download
                  </span>
                </PrimaryButton>
              }
            >
              <pre className="text-[11px] font-mono text-[#1E293B] bg-[#F8FAFC] border border-[#E2E8F0] rounded p-3 overflow-x-auto max-h-72">
                {sc.content}
              </pre>
            </Panel>
          ))}
        </div>
      )}
    </div>
  );
}
