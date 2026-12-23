import type { ModelMetrics } from '../types.ts';

function computeBinaryStats(labels: number[], preds: number[]) {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (let i = 0; i < labels.length; i++) {
    const y = labels[i];
    const p = preds[i];
    if (y === 1 && p === 1) tp++;
    else if (y === 0 && p === 1) fp++;
    else if (y === 0 && p === 0) tn++;
    else fn++;
  }
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const fpr = fp + tn > 0 ? fp / (fp + tn) : 0;
  return { tp, fp, tn, fn, precision, recall, f1, fpr };
}

/**
 * Exact trapezoidal Precision-Recall AUC (PR-AUC) over score-sorted points.
 */
export function computePrAuc(labels: number[], scores: number[]): number {
  const positives = labels.filter((l) => l === 1).length;
  if (positives === 0 || labels.length === 0) return 0;

  const pairs = labels.map((label, i) => ({ label, score: scores[i] }));
  pairs.sort((a, b) => b.score - a.score);

  let tp = 0;
  let fp = 0;
  let prevRecall = 0;
  let prevPrecision = 1;
  let area = 0;

  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i].label === 1) tp++;
    else fp++;

    const recall = tp / positives;
    const precision = tp / (tp + fp);
    area += (recall - prevRecall) * ((precision + prevPrecision) / 2);
    prevRecall = recall;
    prevPrecision = precision;
  }

  return Math.max(0, Math.min(1, area));
}

export function computeMetrics(
  modelKey: ModelMetrics['modelKey'],
  modelName: string,
  labels: number[],
  scores: number[],
  threshold: number,
  latencyMs: number,
  throughputTps: number,
  splitIdx: number,
  driftDetections: number,
  adaptationsCount: number,
  explicitPreds?: number[],
): ModelMetrics {
  const preds = explicitPreds ?? scores.map((s) => (s > threshold ? 1 : 0));
  const overall = computeBinaryStats(labels, preds);
  const prAuc = computePrAuc(labels, scores);

  const preLabels = labels.slice(0, Math.max(1, splitIdx));
  const prePreds = preds.slice(0, Math.max(1, splitIdx));
  const postLabels = labels.slice(Math.max(1, splitIdx));
  const postPreds = preds.slice(Math.max(1, splitIdx));

  const preStats = computeBinaryStats(preLabels, prePreds);
  const postStats = computeBinaryStats(postLabels, postPreds);

  return {
    modelKey,
    modelName,
    precision: Number(overall.precision.toFixed(4)),
    recall: Number(overall.recall.toFixed(4)),
    f1: Number(overall.f1.toFixed(4)),
    prAuc: Number(prAuc.toFixed(4)),
    fpr: Number(overall.fpr.toFixed(4)),
    latencyMs: Number(latencyMs.toFixed(3)),
    throughputTps: Math.round(throughputTps),
    threshold: Number(threshold.toFixed(4)),
    tp: overall.tp,
    fp: overall.fp,
    tn: overall.tn,
    fn: overall.fn,
    preDriftF1: Number(preStats.f1.toFixed(4)),
    postDriftF1: Number(postStats.f1.toFixed(4)),
    preDriftFpr: Number(preStats.fpr.toFixed(4)),
    postDriftFpr: Number(postStats.fpr.toFixed(4)),
    driftDetections,
    adaptationsCount,
  };
}
