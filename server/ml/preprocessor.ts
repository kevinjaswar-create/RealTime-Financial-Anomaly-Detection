import type {
  ColumnMapping,
  PreprocessedRecord,
  PreprocessingConfig,
  RawTransaction,
} from '../types.ts';

function safeNumber(value: string | number | undefined): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'nan' || trimmed.toLowerCase() === 'null') {
    return null;
  }
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

export function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function inspectCsv(csvText: string): {
  columns: string[];
  rowCount: number;
  preview: Record<string, string>[];
  suggestedMapping: ColumnMapping;
} {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);

  if (lines.length < 2) {
    throw new Error('CSV must include a header row and at least one transaction row.');
  }

  const columns = parseCsvLine(lines[0]).map((c) => c.trim());
  if (columns.length < 2) {
    throw new Error('CSV must contain at least 2 columns.');
  }

  const preview: Record<string, string>[] = [];
  const limit = Math.min(lines.length, 6);
  for (let i = 1; i < limit; i++) {
    const vals = parseCsvLine(lines[i]);
    const row: Record<string, string> = {};
    columns.forEach((col, idx) => {
      row[col] = vals[idx] ?? '';
    });
    preview.push(row);
  }

  const lowerMap = new Map(columns.map((c) => [c.toLowerCase(), c]));
  const pick = (...candidates: string[]) => {
    for (const c of candidates) {
      if (lowerMap.has(c.toLowerCase())) return lowerMap.get(c.toLowerCase());
    }
    return undefined;
  };

  const timestamp = pick('step', 'time', 'timestamp', 'transactiondt', 'tx_step') ?? columns[0];
  const amount = pick('amount', 'transactionamt', 'tx_amount', 'amt') ?? columns[1] ?? columns[0];
  const type = pick('type', 'tx_type', 'productcd', 'category');
  const oldbalanceOrg = pick('oldbalanceorg', 'oldbalanceorig', 'old_balance_orig');
  const newbalanceOrig = pick('newbalanceorig', 'new_balance_orig');
  const oldbalanceDest = pick('oldbalancedest', 'old_balance_dest');
  const newbalanceDest = pick('newbalancedest', 'new_balance_dest');
  const label = pick('isfraud', 'class', 'label', 'fraud');

  const reserved = new Set(
    [timestamp, amount, type, oldbalanceOrg, newbalanceOrig, oldbalanceDest, newbalanceDest, label].filter(
      Boolean,
    ) as string[],
  );

  const numericFeatures: string[] = [];
  const categoricalFeatures: string[] = [];

  for (const col of columns) {
    if (reserved.has(col)) continue;
    if (col.toLowerCase().startsWith('name') || col.toLowerCase() === 'id' || col.toLowerCase() === 'isflaggedfraud') {
      continue;
    }
    const sampleVals = preview.map((r) => r[col]).filter((v) => v !== '');
    const numericRatio =
      sampleVals.length > 0
        ? sampleVals.filter((v) => safeNumber(v) !== null).length / sampleVals.length
        : 0;
    if (numericRatio >= 0.7 && numericFeatures.length < 10) {
      numericFeatures.push(col);
    } else if (categoricalFeatures.length < 3 && sampleVals.length > 0) {
      categoricalFeatures.push(col);
    }
  }

  return {
    columns,
    rowCount: lines.length - 1,
    preview,
    suggestedMapping: {
      timestamp,
      amount,
      type,
      oldbalanceOrg,
      newbalanceOrig,
      oldbalanceDest,
      newbalanceDest,
      label,
      numericFeatures,
      categoricalFeatures,
    },
  };
}

export function parseCsvTransactions(
  csvText: string,
  mapping: ColumnMapping,
  maxRows = 6000,
): {
  transactions: RawTransaction[];
  missingValues: Record<string, number>;
  duplicateCount: number;
  invalidRowCount: number;
} {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);

  if (lines.length < 2) {
    throw new Error('CSV contains no data rows.');
  }

  const header = parseCsvLine(lines[0]);
  const colIndex = new Map<string, number>();
  header.forEach((h, i) => colIndex.set(h, i));

  const missingValues: Record<string, number> = {};
  const bumpMissing = (k: string) => {
    missingValues[k] = (missingValues[k] ?? 0) + 1;
  };

  const transactions: RawTransaction[] = [];
  const seenKeys = new Set<string>();
  let duplicateCount = 0;
  let invalidRowCount = 0;

  const totalDataRows = lines.length - 1;
  const stride = totalDataRows > maxRows ? Math.ceil(totalDataRows / maxRows) : 1;

  for (let i = 1; i <= totalDataRows; i += stride) {
    const vals = parseCsvLine(lines[i]);
    if (vals.length < 2) {
      invalidRowCount++;
      continue;
    }

    const getVal = (col?: string) => {
      if (!col) return undefined;
      const idx = colIndex.get(col);
      return idx !== undefined ? vals[idx] : undefined;
    };

    const stepVal = safeNumber(getVal(mapping.timestamp));
    const amountVal = safeNumber(getVal(mapping.amount));
    if (amountVal === null || amountVal < 0) {
      bumpMissing('amount');
      invalidRowCount++;
      continue;
    }

    const step = stepVal ?? i;
    if (stepVal === null) bumpMissing('timestamp');

    const typeRaw = getVal(mapping.type);
    const type = typeRaw && typeRaw.length > 0 ? typeRaw.toUpperCase() : 'STANDARD';
    if (mapping.type && (!typeRaw || typeRaw.length === 0)) bumpMissing('type');

    const oldOrgRaw = safeNumber(getVal(mapping.oldbalanceOrg));
    const newOrgRaw = safeNumber(getVal(mapping.newbalanceOrig));
    const oldDestRaw = safeNumber(getVal(mapping.oldbalanceDest));
    const newDestRaw = safeNumber(getVal(mapping.newbalanceDest));

    if (mapping.oldbalanceOrg && oldOrgRaw === null) bumpMissing('oldbalanceOrg');
    if (mapping.newbalanceOrig && newOrgRaw === null) bumpMissing('newbalanceOrig');
    if (mapping.oldbalanceDest && oldDestRaw === null) bumpMissing('oldbalanceDest');
    if (mapping.newbalanceDest && newDestRaw === null) bumpMissing('newbalanceDest');

    const labelRaw = safeNumber(getVal(mapping.label));
    const label = labelRaw !== null ? (labelRaw > 0 ? 1 : 0) : undefined;

    const extraNumeric: Record<string, number> = {};
    for (const col of mapping.numericFeatures) {
      const nv = safeNumber(getVal(col));
      if (nv === null) {
        bumpMissing(col);
        extraNumeric[col] = Number.NaN;
      } else {
        extraNumeric[col] = nv;
      }
    }

    const extraCategorical: Record<string, string> = {};
    for (const col of mapping.categoricalFeatures) {
      const cv = getVal(col);
      if (!cv) {
        bumpMissing(col);
        extraCategorical[col] = 'UNKNOWN';
      } else {
        extraCategorical[col] = cv;
      }
    }

    const oldbalanceOrg = oldOrgRaw ?? Number.NaN;
    const newbalanceOrig = newOrgRaw ?? Number.NaN;
    const oldbalanceDest = oldDestRaw ?? Number.NaN;
    const newbalanceDest = newDestRaw ?? Number.NaN;

    const dedupeKey = `${step}|${amountVal.toFixed(2)}|${type}|${oldOrgRaw ?? ''}|${newOrgRaw ?? ''}`;
    if (seenKeys.has(dedupeKey)) {
      duplicateCount++;
      continue;
    }
    seenKeys.add(dedupeKey);

    transactions.push({
      id: `TX-${String(i).padStart(6, '0')}`,
      step,
      amount: amountVal,
      type,
      oldbalanceOrg,
      newbalanceOrig,
      oldbalanceDest,
      newbalanceDest,
      label,
      extraNumeric,
      extraCategorical,
      rawLine: i,
    });
  }

  // Chronological ordering is mandatory to avoid temporal leakage
  transactions.sort((a, b) => a.step - b.step);

  return {
    transactions,
    missingValues,
    duplicateCount,
    invalidRowCount,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function computeDerivedNumeric(tx: RawTransaction): Record<string, number> {
  const hour = ((tx.step % 24) + 24) % 24;
  const origDelta =
    Number.isFinite(tx.oldbalanceOrg) && Number.isFinite(tx.newbalanceOrig)
      ? tx.oldbalanceOrg - tx.newbalanceOrig
      : Number.NaN;
  const destDelta =
    Number.isFinite(tx.oldbalanceDest) && Number.isFinite(tx.newbalanceDest)
      ? tx.newbalanceDest - tx.oldbalanceDest
      : Number.NaN;
  const origErr =
    Number.isFinite(origDelta) ? tx.amount - origDelta : Number.NaN;
  const destErr =
    Number.isFinite(destDelta) ? tx.amount - destDelta : Number.NaN;
  const amountToOrigRatio =
    Number.isFinite(tx.oldbalanceOrg)
      ? tx.amount / (Math.abs(tx.oldbalanceOrg) + 1)
      : Number.NaN;

  const base: Record<string, number> = {
    log_amount: Math.log1p(Math.max(0, tx.amount)),
    oldbalanceOrg: Number.isFinite(tx.oldbalanceOrg) ? Math.log1p(Math.max(0, tx.oldbalanceOrg)) : Number.NaN,
    newbalanceOrig: Number.isFinite(tx.newbalanceOrig) ? Math.log1p(Math.max(0, tx.newbalanceOrig)) : Number.NaN,
    oldbalanceDest: Number.isFinite(tx.oldbalanceDest) ? Math.log1p(Math.max(0, tx.oldbalanceDest)) : Number.NaN,
    newbalanceDest: Number.isFinite(tx.newbalanceDest) ? Math.log1p(Math.max(0, tx.newbalanceDest)) : Number.NaN,
    orig_balance_delta: Number.isFinite(origDelta) ? Math.sign(origDelta) * Math.log1p(Math.abs(origDelta)) : Number.NaN,
    dest_balance_delta: Number.isFinite(destDelta) ? Math.sign(destDelta) * Math.log1p(Math.abs(destDelta)) : Number.NaN,
    orig_accounting_err: Number.isFinite(origErr) ? Math.sign(origErr) * Math.log1p(Math.abs(origErr)) : Number.NaN,
    dest_accounting_err: Number.isFinite(destErr) ? Math.sign(destErr) * Math.log1p(Math.abs(destErr)) : Number.NaN,
    amount_to_orig_ratio: Number.isFinite(amountToOrigRatio) ? Math.log1p(Math.max(0, amountToOrigRatio)) : Number.NaN,
    hour_sin: Math.sin((2 * Math.PI * hour) / 24),
    hour_cos: Math.cos((2 * Math.PI * hour) / 24),
  };

  if (tx.extraNumeric) {
    for (const [k, v] of Object.entries(tx.extraNumeric)) {
      base[`ext_${k}`] = v;
    }
  }
  return base;
}

export function fitAndTransformDataset(
  datasetId: string,
  transactions: RawTransaction[],
  missingValueCounts: Record<string, number>,
  duplicateCount: number,
  invalidRowCount: number,
  trainRatio = 0.5,
  valRatio = 0.15,
): {
  config: PreprocessingConfig;
  records: PreprocessedRecord[];
} {
  if (transactions.length < 30) {
    throw new Error('At least 30 valid transaction records are required for chronological preprocessing.');
  }

  const ordered = [...transactions].sort((a, b) => a.step - b.step);
  const n = ordered.length;
  const trainEndIdx = Math.max(10, Math.floor(n * trainRatio));
  const valEndIdx = Math.max(trainEndIdx + 5, Math.floor(n * (trainRatio + valRatio)));

  const trainTxs = ordered.slice(0, trainEndIdx);

  // Determine numeric feature keys that actually have finite data in train
  const sampleDerived = trainTxs.map(computeDerivedNumeric);
  const candidateKeys = Object.keys(sampleDerived[0]);
  const numericStats: PreprocessingConfig['numericStats'] = {};
  const activeNumericKeys: string[] = [];

  for (const key of candidateKeys) {
    const vals = sampleDerived.map((d) => d[key]).filter((v) => Number.isFinite(v));
    if (vals.length === 0) continue; // drop columns with no train values
    const med = median(vals);
    const mean = vals.reduce((acc, v) => acc + v, 0) / vals.length;
    const variance = vals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / vals.length;
    const std = Math.sqrt(variance);
    let min = vals[0];
    let max = vals[0];
    for (const v of vals) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    numericStats[key] = {
      mean,
      std: std > 1e-6 ? std : 1,
      median: med,
      min,
      max,
    };
    activeNumericKeys.push(key);
  }

  // Fit categorical levels strictly on train split (top 6 levels max to avoid sparse bloat)
  const typeCounts = new Map<string, number>();
  for (const tx of trainTxs) {
    typeCounts.set(tx.type, (typeCounts.get(tx.type) ?? 0) + 1);
  }
  const topTypes = [...typeCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([k]) => k);

  const categoricalLevels: Record<string, string[]> = { type: topTypes };
  const featureNames = [
    ...activeNumericKeys,
    ...topTypes.map((t) => `type_${t}`),
  ];

  const config: PreprocessingConfig = {
    id: `prep-${Date.now()}`,
    datasetId,
    featureNames,
    numericStats,
    categoricalLevels,
    splitBoundaries: {
      trainEndStep: ordered[trainEndIdx - 1].step,
      valEndStep: ordered[valEndIdx - 1].step,
      trainCount: trainEndIdx,
      valCount: valEndIdx - trainEndIdx,
      testCount: n - valEndIdx,
    },
    missingValueCounts,
    duplicateCount,
    invalidRowCount,
    fitOnlyOnTrain: true,
    createdAt: new Date().toISOString(),
  };

  const records: PreprocessedRecord[] = ordered.map((tx, idx) => {
    const split = idx < trainEndIdx ? 'train' : idx < valEndIdx ? 'val' : 'test';
    return {
      id: tx.id,
      step: tx.step,
      split,
      vector: transformSingle(tx, config),
      rawSummary: {
        amount: tx.amount,
        type: tx.type,
        oldbalanceOrg: Number.isFinite(tx.oldbalanceOrg) ? tx.oldbalanceOrg : 0,
        newbalanceOrig: Number.isFinite(tx.newbalanceOrig) ? tx.newbalanceOrig : 0,
        oldbalanceDest: Number.isFinite(tx.oldbalanceDest) ? tx.oldbalanceDest : 0,
        newbalanceDest: Number.isFinite(tx.newbalanceDest) ? tx.newbalanceDest : 0,
        label: tx.label,
      },
    };
  });

  return { config, records };
}

export function transformSingle(tx: RawTransaction, config: PreprocessingConfig): number[] {
  const derived = computeDerivedNumeric(tx);
  const vec: number[] = [];

  for (const name of config.featureNames) {
    if (name.startsWith('type_')) {
      const targetType = name.slice(5);
      vec.push(tx.type.toUpperCase() === targetType.toUpperCase() ? 1 : 0);
    } else {
      const stats = config.numericStats[name];
      const raw = derived[name];
      const imputed = Number.isFinite(raw) ? raw : stats.median;
      const scaled = (imputed - stats.mean) / stats.std;
      // Clip extreme outliers at [-6, 6] to stabilize neural reconstruction
      vec.push(Math.max(-6, Math.min(6, scaled)));
    }
  }
  return vec;
}
