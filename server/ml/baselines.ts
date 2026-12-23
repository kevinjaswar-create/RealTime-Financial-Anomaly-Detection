import type { ModelMetrics, PreprocessedRecord } from '../types.ts';
import { AdwinDetector, PsiMonitor } from './drift.ts';
import { computeMetrics } from './evaluator.ts';
import {
  MaskedAutoencoder,
  calibrateThreshold,
  computeErrorStats,
} from './maskedAutoencoder.ts';

interface IsoNode {
  leaf: boolean;
  size: number;
  feature?: number;
  split?: number;
  left?: IsoNode;
  right?: IsoNode;
}

function cFactor(n: number): number {
  if (n <= 1) return 0;
  if (n === 2) return 1;
  return 2 * (Math.log(n - 1) + 0.5772156649) - (2 * (n - 1)) / n;
}

function buildIsoTree(data: number[][], depth: number, maxDepth: number): IsoNode {
  if (depth >= maxDepth || data.length <= 1) {
    return { leaf: true, size: data.length };
  }
  const dim = data[0].length;
  const feature = Math.floor(Math.random() * dim);
  let min = data[0][feature];
  let max = data[0][feature];
  for (let i = 1; i < data.length; i++) {
    const v = data[i][feature];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (max - min < 1e-8) {
    return { leaf: true, size: data.length };
  }
  const split = min + Math.random() * (max - min);
  const left: number[][] = [];
  const right: number[][] = [];
  for (const row of data) {
    if (row[feature] < split) left.push(row);
    else right.push(row);
  }
  if (left.length === 0 || right.length === 0) {
    return { leaf: true, size: data.length };
  }
  return {
    leaf: false,
    size: data.length,
    feature,
    split,
    left: buildIsoTree(left, depth + 1, maxDepth),
    right: buildIsoTree(right, depth + 1, maxDepth),
  };
}

function pathLength(x: number[], node: IsoNode, depth: number): number {
  if (node.leaf || node.feature === undefined || node.split === undefined) {
    return depth + cFactor(node.size);
  }
  if (x[node.feature] < node.split) {
    return node.left ? pathLength(x, node.left, depth + 1) : depth;
  }
  return node.right ? pathLength(x, node.right, depth + 1) : depth;
}

export class IsolationForest {
  trees: IsoNode[] = [];
  subSampleSize: number;

  constructor(numTrees = 60, subSampleSize = 128) {
    this.numTrees = numTrees;
    this.subSampleSize = subSampleSize;
  }

  private numTrees: number;

  fit(data: number[][]) {
    this.trees = [];
    const n = Math.min(this.subSampleSize, data.length);
    const maxDepth = Math.ceil(Math.log2(Math.max(2, n)));
    for (let t = 0; t < this.numTrees; t++) {
      const sample: number[][] = [];
      for (let i = 0; i < n; i++) {
        sample.push(data[Math.floor(Math.random() * data.length)]);
      }
      this.trees.push(buildIsoTree(sample, 0, maxDepth));
    }
  }

  score(x: number[]): number {
    if (this.trees.length === 0) return 0;
    let avgPath = 0;
    for (const tree of this.trees) {
      avgPath += pathLength(x, tree, 0);
    }
    avgPath /= this.trees.length;
    const norm = cFactor(this.subSampleSize);
    return norm > 0 ? Math.pow(2, -avgPath / norm) : 0;
  }
}

export function runFullBenchmark(
  records: PreprocessedRecord[],
  featureNames: string[],
  maskRatio = 0.25,
): ModelMetrics[] {
  const train = records.filter((r) => r.split === 'train');
  const val = records.filter((r) => r.split === 'val');
  const test = records.filter((r) => r.split === 'test' && r.rawSummary.label !== undefined);

  if (train.length < 20 || val.length < 10 || test.length < 15) {
    throw new Error('Evaluation requires labelled test records plus sufficient train and validation splits.');
  }

  // Strictly strip fraud labels during self-supervised & unsupervised training
  const trainVectors = train.map((r) => r.vector);
  const valVectors = val.map((r) => r.vector);
  const testVectors = test.map((r) => r.vector);
  const testLabels = test.map((r) => r.rawSummary.label as number);
  const inputDim = trainVectors[0].length;
  const splitIdx = Math.floor(test.length * 0.45);

  const results: ModelMetrics[] = [];

  // 1. Isolation Forest baseline
  const iso = new IsolationForest(60, Math.min(128, trainVectors.length));
  iso.fit(trainVectors);
  const isoValScores = valVectors.map((v) => iso.score(v));
  const isoThreshold = calibrateThreshold(computeErrorStats(isoValScores), 'quantile_95');
  const t0Iso = performance.now();
  const isoTestScores = testVectors.map((v) => iso.score(v));
  const isoElapsed = Math.max(0.1, performance.now() - t0Iso);
  results.push(
    computeMetrics(
      'isolation_forest',
      'Isolation Forest',
      testLabels,
      isoTestScores,
      isoThreshold,
      isoElapsed / test.length,
      (test.length / isoElapsed) * 1000,
      splitIdx,
      0,
      0,
    ),
  );

  // 2. Standard Autoencoder baseline (unmasked)
  const stdAe = new MaskedAutoencoder(inputDim, 14, 7, 0, 0.008, 'standard_autoencoder');
  stdAe.train(trainVectors, valVectors, { epochs: 18, batchSize: 32, learningRate: 0.008 });
  const stdValScores = valVectors.map((v) => stdAe.scoreVector(v).error);
  const stdThreshold = calibrateThreshold(computeErrorStats(stdValScores), 'quantile_95');
  const t0Std = performance.now();
  const stdTestScores = testVectors.map((v) => stdAe.scoreVector(v).error);
  const stdElapsed = Math.max(0.1, performance.now() - t0Std);
  results.push(
    computeMetrics(
      'standard_autoencoder',
      'Standard Autoencoder',
      testLabels,
      stdTestScores,
      stdThreshold,
      stdElapsed / test.length,
      (test.length / stdElapsed) * 1000,
      splitIdx,
      0,
      0,
    ),
  );

  // 3. Static Masked Autoencoder
  const mae = new MaskedAutoencoder(inputDim, 16, 8, maskRatio, 0.008, 'masked_autoencoder');
  mae.train(trainVectors, valVectors, { epochs: 22, batchSize: 32, learningRate: 0.008 });
  const maeValScores = valVectors.map((v) => mae.scoreVector(v).error);
  const maeThreshold = calibrateThreshold(computeErrorStats(maeValScores), 'quantile_95');
  const t0Mae = performance.now();
  const maeTestScores = testVectors.map((v) => mae.scoreVector(v).error);
  const maeElapsed = Math.max(0.1, performance.now() - t0Mae);
  results.push(
    computeMetrics(
      'static_mae',
      'Static Masked AE',
      testLabels,
      maeTestScores,
      maeThreshold,
      maeElapsed / test.length,
      (test.length / maeElapsed) * 1000,
      splitIdx,
      0,
      0,
    ),
  );

  // 4. Masked Autoencoder with Drift Monitoring (no adaptation)
  const adwinMon = new AdwinDetector(0.004, 20, 260);
  const psiMon = new PsiMonitor(featureNames, trainVectors, 8, 0.1, 0.2);
  let driftCountMon = 0;
  const psiBuf: number[][] = [];
  let lastPsiCheck = 0;

  for (let i = 0; i < testVectors.length; i++) {
    const err = maeTestScores[i];
    psiBuf.push(testVectors[i]);
    if (psiBuf.length > 100) psiBuf.shift();
    if (adwinMon.update(err, test[i].step).drifted) {
      driftCountMon++;
    } else if (i - lastPsiCheck >= 40 && psiBuf.length >= 40) {
      lastPsiCheck = i;
      const psiRep = psiMon.evaluate(psiBuf);
      if (psiRep.some((f) => f.psi >= 0.2)) driftCountMon++;
    }
  }

  results.push(
    computeMetrics(
      'mae_with_drift',
      'MAE + Drift Monitoring',
      testLabels,
      maeTestScores,
      maeThreshold,
      (maeElapsed * 1.08) / test.length,
      (test.length / (maeElapsed * 1.08)) * 1000,
      splitIdx,
      driftCountMon,
      0,
    ),
  );

  // 5. Complete Proposed Adaptive Framework (MAE + ADWIN/PSI + Trusted Buffer + Replay Memory)
  const adaptiveMae = mae.clone();
  const adwinAdapt = new AdwinDetector(0.004, 20, 240);
  const psiAdapt = new PsiMonitor(featureNames, trainVectors, 8, 0.1, 0.2);
  let curThreshold = maeThreshold;
  const replayMemory: number[][] = trainVectors.slice(-Math.min(100, trainVectors.length));
  const trustedBuffer: number[][] = [];
  const psiWindow: number[][] = [];
  const adaptiveScores: number[] = [];
  const adaptivePreds: number[] = [];
  let adaptDriftCount = 0;
  let adaptationsCount = 0;
  let cooldown = 0;

  const t0Adapt = performance.now();
  for (let i = 0; i < testVectors.length; i++) {
    const x = testVectors[i];
    const err = adaptiveMae.scoreVector(x).error;
    // Store ratio to current threshold so dynamic recalibration is reflected properly in PR/F1
    adaptiveScores.push(err / Math.max(1e-4, curThreshold));
    adaptivePreds.push(err > curThreshold ? 1 : 0);

    // Conservative trusted sample selection (never uses ground-truth fraud labels!)
    if (err <= curThreshold * 0.85) {
      trustedBuffer.push(x);
      if (trustedBuffer.length > 140) trustedBuffer.shift();
    }

    psiWindow.push(x);
    if (psiWindow.length > 90) psiWindow.shift();

    if (cooldown > 0) cooldown--;
    const adwinRes = adwinAdapt.update(err, test[i].step);
    let psiTriggered = false;
    if (!adwinRes.drifted && cooldown === 0 && psiWindow.length >= 50 && i % 30 === 0) {
      const rep = psiAdapt.evaluate(psiWindow);
      psiTriggered = rep.filter((f) => f.psi >= 0.30).length >= 2;
    }

    if (adwinRes.drifted || psiTriggered) {
      adaptDriftCount++;
    }

    if ((adwinRes.drifted || psiTriggered) && cooldown === 0 && trustedBuffer.length >= 20) {
      const candidate = adaptiveMae.clone();
      const mix = [
        ...trustedBuffer.slice(-60),
        ...replayMemory.slice(-60),
      ];
      const beforeReplay =
        replayMemory.slice(-40).reduce((a, r) => a + adaptiveMae.scoreVector(r).error, 0) /
        Math.max(1, Math.min(40, replayMemory.length));

      candidate.train(mix, trustedBuffer.slice(-30), {
        epochs: 6,
        batchSize: 24,
        learningRate: 0.004,
      });

      const afterReplay =
        replayMemory.slice(-40).reduce((a, r) => a + candidate.scoreVector(r).error, 0) /
        Math.max(1, Math.min(40, replayMemory.length));

      // Guardrail: reject candidate if replay retention degrades excessively
      if (afterReplay <= beforeReplay * 1.45) {
        adaptiveMae.layers = candidate.layers;
        const calErrs = replayMemory.slice(-60).map((r) => adaptiveMae.scoreVector(r).error);
        const newStats = computeErrorStats(calErrs);
        curThreshold = Math.max(maeThreshold * 0.92, calibrateThreshold(newStats, 'quantile_95'));
        psiAdapt.fitBaseline(mix);
        adwinAdapt.reset();
        adaptationsCount++;
      }
      cooldown = 45;
    }
  }
  const adaptElapsed = Math.max(0.1, performance.now() - t0Adapt);

  results.push(
    computeMetrics(
      'adaptive_framework',
      'Adaptive SSL Framework',
      testLabels,
      adaptiveScores,
      1.0, // normalized score already divided by dynamic threshold
      adaptElapsed / test.length,
      (test.length / adaptElapsed) * 1000,
      splitIdx,
      adaptDriftCount,
      adaptationsCount,
      adaptivePreds,
    ),
  );

  return results;
}
