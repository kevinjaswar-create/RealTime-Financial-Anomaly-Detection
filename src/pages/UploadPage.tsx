import React, { useCallback, useEffect, useState } from 'react';
import { Upload } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api.ts';
import { syncDatasetToFirestore } from '../lib/firebase.ts';
import type { ColumnMapping, DatasetInfo, DriftScenario, PageRoute, PreprocessingConfig } from '../lib/types.ts';
import { useRealtime } from '../context/RealtimeContext.tsx';
import {
  MetricBlock,
  NoticeStrip,
  PageHeader,
  Panel,
  PrimaryButton,
  formatDateTime,
} from '../components/UiPrimitives.tsx';

export function UploadPage({ onNavigate }: { onNavigate: (r: PageRoute) => void }) {
  const { pushToast } = useRealtime();
  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const [prepConfig, setPrepConfig] = useState<PreprocessingConfig | null>(null);
  const [fileName, setFileName] = useState('');
  const [csvText, setCsvText] = useState('');
  const [columns, setColumns] = useState<string[]>([]);
  const [preview, setPreview] = useState<Record<string, string>[]>([]);
  const [rowCount, setRowCount] = useState(0);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [scenario, setScenario] = useState<DriftScenario>('abrupt');
  const [synRows, setSynRows] = useState(1200);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchDatasets = useCallback(async () => {
    try {
      const { data } = await api.get('/datasets');
      setDatasets(data.datasets ?? []);
      setPrepConfig(data.prepConfig ?? null);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    fetchDatasets();
  }, [fetchDatasets]);

  const handleFile = async (file: File) => {
    setError(null);
    if (!file.name.toLowerCase().endsWith('.csv')) {
      setError('Only CSV transaction files are supported.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('File size exceeds the 10 MB interactive upload limit.');
      return;
    }
    const text = await file.text();
    setFileName(file.name.replace(/\.csv$/i, ''));
    setCsvText(text);
    setLoading(true);
    try {
      const { data } = await api.post('/datasets/inspect', { csvText: text });
      setColumns(data.columns);
      setPreview(data.preview);
      setRowCount(data.rowCount);
      setMapping(data.suggestedMapping);
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not parse CSV header.'));
    } finally {
      setLoading(false);
    }
  };

  const handleCommitUpload = async () => {
    if (!csvText || !mapping) return;
    setLoading(true);
    setError(null);
    try {
      const { data } = await api.post('/datasets/upload', {
        name: fileName || 'Uploaded Dataset',
        csvText,
        mapping,
      });
      await syncDatasetToFirestore(data.dataset);
      pushToast({
        tone: 'success',
        title: 'Dataset preprocessed chronologically',
        detail: `${data.dataset.validRowCount} valid rows · ${data.dataset.featureNames.length} features`,
      });
      setCsvText('');
      setColumns([]);
      setPreview([]);
      setMapping(null);
      await fetchDatasets();
    } catch (err) {
      setError(extractErrorMessage(err, 'Upload failed.'));
    } finally {
      setLoading(false);
    }
  };

  const handleGenerateSynthetic = async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await api.post('/datasets/synthetic', {
        scenario,
        rows: synRows,
      });
      await syncDatasetToFirestore(data.dataset);
      pushToast({
        tone: 'success',
        title: 'Synthetic controlled-drift dataset created',
        detail: `${data.dataset.validRowCount} rows (${scenario.replace(/_/g, ' ')})`,
      });
      await fetchDatasets();
    } catch (err) {
      setError(extractErrorMessage(err, 'Synthetic generation failed.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Transaction Upload & Preprocessing"
        description="Import PaySim, ULB Credit Card, IEEE-CIS, or custom CSV datasets. All scalers, imputers, and encoders fit strictly on the chronological training split to prevent leakage."
        actions={
          datasets.length > 0 ? (
            <PrimaryButton onClick={() => onNavigate('anomaly-detection')}>
              Proceed to SSL Training
            </PrimaryButton>
          ) : undefined
        }
      />

      {error && <NoticeStrip tone="danger">{error}</NoticeStrip>}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Panel
          title="Upload CSV Dataset"
          subtitle="Supports PaySim, ULB, IEEE-CIS, or custom headers up to 10 MB"
          className="lg:col-span-7"
        >
          <label className="block border border-dashed border-[#CBD5E1] rounded-lg p-8 text-center bg-[#F8FAFC] hover:bg-[#F1F5F9] cursor-pointer">
            <Upload className="w-6 h-6 text-[#2563EB] mx-auto" />
            <div className="mt-2 text-sm font-medium text-[#0F172A]">
              Choose a transaction CSV file
            </div>
            <div className="mt-1 text-xs text-[#64748B]">
              Validates headers, removes duplicates, imputes missing values, and derives balance features
            </div>
            <input
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFile(f);
              }}
            />
          </label>

          {mapping && columns.length > 0 && (
            <div className="mt-5 space-y-4">
              <div className="flex items-center justify-between text-xs text-[#475569]">
                <span>
                  Detected <strong className="text-[#0F172A]">{rowCount.toLocaleString()}</strong> rows and{' '}
                  <strong className="text-[#0F172A]">{columns.length}</strong> columns
                </span>
                <input
                  type="text"
                  value={fileName}
                  onChange={(e) => setFileName(e.target.value)}
                  className="px-2.5 py-1 border border-[#CBD5E1] rounded text-xs w-48"
                  placeholder="Dataset name"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                {[
                  { key: 'timestamp', label: 'Timestamp / Step' },
                  { key: 'amount', label: 'Amount' },
                  { key: 'type', label: 'Type (Optional)' },
                  { key: 'oldbalanceOrg', label: 'Old Bal Orig' },
                  { key: 'newbalanceOrig', label: 'New Bal Orig' },
                  { key: 'label', label: 'Eval Label (Excluded from SSL)' },
                ].map(({ key, label }) => (
                  <div key={key}>
                    <label className="block text-[#64748B] mb-1">{label}</label>
                    <select
                      value={(mapping[key as keyof ColumnMapping] as string) || ''}
                      onChange={(e) =>
                        setMapping({
                          ...mapping,
                          [key]: e.target.value || undefined,
                        })
                      }
                      className="w-full px-2 py-1.5 border border-[#CBD5E1] rounded bg-white text-xs"
                    >
                      <option value="">None</option>
                      {columns.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              {preview.length > 0 && (
                <div className="overflow-x-auto border border-[#E2E8F0] rounded">
                  <table className="w-full text-[11px] font-mono">
                    <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0]">
                      <tr>
                        {columns.slice(0, 7).map((c) => (
                          <th key={c} className="px-2.5 py-1.5 text-left font-medium text-[#475569]">
                            {c}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1F5F9]">
                      {preview.map((row, idx) => (
                        <tr key={idx}>
                          {columns.slice(0, 7).map((c) => (
                            <td key={c} className="px-2.5 py-1.5 text-[#0F172A] truncate max-w-[140px]">
                              {row[c]}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <PrimaryButton onClick={handleCommitUpload} disabled={loading}>
                {loading ? 'Processing...' : 'Validate & Fit Chronological Split'}
              </PrimaryButton>
            </div>
          )}
        </Panel>

        <Panel
          title="Synthetic Controlled-Drift Generator"
          subtitle="Explicitly tagged synthetic PaySim-schema data for reproducible drift testing"
          className="lg:col-span-5"
        >
          <div className="space-y-4">
            <NoticeStrip tone="info">
              Generated benchmarks are tagged <strong>SYNTHETIC</strong> and simulate controlled drift
              separately from natural patterns in uploaded PaySim, ULB, or IEEE-CIS CSV files.
            </NoticeStrip>

            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">
                Experimental scenario
              </label>
              <select
                value={scenario}
                onChange={(e) => setScenario(e.target.value as DriftScenario)}
                className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-md bg-white"
              >
                <option value="stable">Stable transaction behaviour</option>
                <option value="abrupt">Abrupt concept drift</option>
                <option value="gradual">Gradual concept drift</option>
                <option value="recurring">Recurring concept drift</option>
                <option value="anomalies_during_drift">Anomalies occurring during drift</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">
                Row count (chronological stream)
              </label>
              <input
                type="number"
                min={200}
                max={2400}
                step={100}
                value={synRows}
                onChange={(e) => setSynRows(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono border border-[#CBD5E1] rounded-md"
              />
            </div>

            <PrimaryButton onClick={handleGenerateSynthetic} disabled={loading}>
              {loading ? 'Generating...' : 'Generate Benchmark Dataset'}
            </PrimaryButton>
          </div>
        </Panel>
      </div>

      {prepConfig && (
        <Panel
          title="Active Preprocessing Configuration (Fit On Training Split Only)"
          subtitle={`${prepConfig.featureNames.length} engineered features · Zero leakage between train, validation, and test partitions`}
        >
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 mb-4">
            <MetricBlock label="Train Split" value={prepConfig.splitBoundaries.trainCount} meta="50% chronological" />
            <MetricBlock label="Validation Split" value={prepConfig.splitBoundaries.valCount} meta="15% calibration" />
            <MetricBlock label="Test Split" value={prepConfig.splitBoundaries.testCount} meta="35% stream eval" />
            <MetricBlock label="Duplicates Removed" value={prepConfig.duplicateCount} />
            <MetricBlock label="Invalid Quarantined" value={prepConfig.invalidRowCount} />
          </div>
          <div className="text-xs text-[#475569] leading-relaxed">
            <strong className="text-[#0F172A]">Engineered features:</strong>{' '}
            <span className="font-mono text-[11px]">{prepConfig.featureNames.join(', ')}</span>
          </div>
        </Panel>
      )}

      <Panel title="Dataset History" subtitle="All uploaded and generated datasets in this session">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                <th className="py-2 text-left font-medium">Name</th>
                <th className="py-2 text-left font-medium">Source</th>
                <th className="py-2 text-right font-medium">Valid Rows</th>
                <th className="py-2 text-right font-medium">Features</th>
                <th className="py-2 text-right font-medium">Eval Fraud Rate</th>
                <th className="py-2 text-right font-medium">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {datasets.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-[#64748B]">
                    No datasets imported yet.
                  </td>
                </tr>
              ) : (
                datasets.map((d) => (
                  <tr key={d.id} className="hover:bg-[#F8FAFC]">
                    <td className="py-2.5 font-medium text-[#0F172A]">{d.name}</td>
                    <td className="py-2.5 text-[#475569]">
                      {d.sourceType === 'synthetic' ? 'Synthetic Benchmark' : 'Uploaded CSV'}
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums">
                      {d.validRowCount.toLocaleString()}
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums">{d.featureNames.length}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums">
                      {d.labeledCount > 0 ? `${(d.imbalanceRatio * 100).toFixed(2)}%` : 'Unlabelled'}
                    </td>
                    <td className="py-2.5 text-right font-mono text-[#64748B]">
                      {formatDateTime(d.createdAt)}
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
