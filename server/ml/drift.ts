import type { DriftEvent, PsiFeatureReport } from '../types.ts';

/**
 * Genuine ADWIN (Adaptive Windowing) concept drift detector
 * implementing Hoeffding-bound sub-window mean split testing.
 * Enforces minimum sub-window length so an isolated anomalous
 * transaction is never misclassified as concept drift.
 */
export class AdwinDetector {
  delta: number;
  minWindowLength: number;
  maxWindowLength: number;
  private window: number[] = [];
  private totalCount = 0;

  constructor(delta = 0.002, minWindowLength = 25, maxWindowLength = 400) {
    this.delta = delta;
    this.minWindowLength = minWindowLength;
    this.maxWindowLength = maxWindowLength;
  }

  getWindowSize(): number {
    return this.window.length;
  }

  getMean(): number {
    if (this.window.length === 0) return 0;
    return this.window.reduce((a, b) => a + b, 0) / this.window.length;
  }

  update(value: number, step: number): {
    drifted: boolean;
    statistic: number;
    threshold: number;
    windowSize: number;
    oldMean: number;
    newMean: number;
    event?: DriftEvent;
  } {
    this.totalCount++;
    // Winsorize extreme single-point outlier contribution to avoid false drift alarms
    const currentMean = this.window.length >= 10 ? this.getMean() : value;
    const boundedVal =
      this.window.length >= 20 ? Math.min(value, Math.max(currentMean * 4.5, 4.0)) : value;

    this.window.push(boundedVal);
    if (this.window.length > this.maxWindowLength) {
      this.window.shift();
    }

    const n = this.window.length;
    if (n < this.minWindowLength * 2) {
      return {
        drifted: false,
        statistic: 0,
        threshold: 0,
        windowSize: n,
        oldMean: currentMean,
        newMean: currentMean,
      };
    }

    // Prefix sums & squared sums for O(n) exact variance evaluation across splits
    let totalSum = 0;
    let totalSq = 0;
    for (let i = 0; i < n; i++) {
      totalSum += this.window[i];
      totalSq += this.window[i] * this.window[i];
    }
    const variance = Math.max(1e-6, totalSq / n - (totalSum / n) ** 2);

    let leftSum = 0;
    let bestDiff = 0;
    let bestCut = -1;
    let bestEps = 0;
    let bestOldMean = 0;
    let bestNewMean = 0;

    for (let i = 0; i < n - this.minWindowLength; i++) {
      leftSum += this.window[i];
      const n0 = i + 1;
      if (n0 < this.minWindowLength) continue;
      const n1 = n - n0;
      const u0 = leftSum / n0;
      const u1 = (totalSum - leftSum) / n1;
      const diff = Math.abs(u0 - u1);

      // ADWIN Hoeffding-variance bound (Bifet & Gavalda, 2007)
      const m = 1 / (1 / n0 + 1 / n1);
      const dPrime = this.delta / Math.log(Math.max(2, n));
      const epsCut =
        Math.sqrt((2 / m) * variance * Math.log(2 / dPrime)) +
        (2 / (3 * m)) * Math.log(2 / dPrime);

      if (diff > epsCut && diff - epsCut > bestDiff - bestEps) {
        bestDiff = diff;
        bestEps = epsCut;
        bestCut = n0;
        bestOldMean = u0;
        bestNewMean = u1;
      }
    }

    if (bestCut !== -1) {
      // Shrink window to post-change segment
      this.window = this.window.slice(bestCut);
      const event: DriftEvent = {
        id: `DRIFT-ADWIN-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        detector: 'ADWIN',
        target: 'reconstruction_error_stream',
        statistic: Number(bestDiff.toFixed(4)),
        threshold: Number(bestEps.toFixed(4)),
        severity: bestDiff > bestEps * 1.45 ? 'High' : 'Moderate',
        windowSize: n,
        sampleStep: step,
        description: `Sustained reconstruction-error mean shifted from ${bestOldMean.toFixed(3)} to ${bestNewMean.toFixed(3)} across ${n} transactions (cut at ${bestCut}).`,
        status: 'Detected',
        detectedAt: new Date().toISOString(),
      };
      return {
        drifted: true,
        statistic: bestDiff,
        threshold: bestEps,
        windowSize: this.window.length,
        oldMean: bestOldMean,
        newMean: bestNewMean,
        event,
      };
    }

    return {
      drifted: false,
      statistic: bestDiff,
      threshold: bestEps,
      windowSize: n,
      oldMean: totalSum / n,
      newMean: totalSum / n,
    };
  }

  reset() {
    this.window = [];
  }
}

/**
 * Genuine Population Stability Index (PSI) monitor using baseline
 * quantile bin edges and Laplace smoothing (1e-6).
 * Standard interpretation:
 *   < 0.10 : Stable
 *   0.10 - 0.20 : Moderate / gradual shift
 *   >= 0.20 : Significant concept drift
 */
export class PsiMonitor {
  numBins: number;
  moderateThreshold: number;
  highThreshold: number;
  featureNames: string[];
  binEdges: number[][] = [];
  baselineProportions: number[][] = [];

  constructor(
    featureNames: string[],
    baselineVectors: number[][],
    numBins = 8,
    moderateThreshold = 0.1,
    highThreshold = 0.2,
  ) {
    this.featureNames = featureNames;
    this.numBins = numBins;
    this.moderateThreshold = moderateThreshold;
    this.highThreshold = highThreshold;
    this.fitBaseline(baselineVectors);
  }

  fitBaseline(baselineVectors: number[][]) {
    const dim = this.featureNames.length;
    this.binEdges = [];
    this.baselineProportions = [];

    for (let d = 0; d < dim; d++) {
      const vals = baselineVectors.map((v) => v[d]).sort((a, b) => a - b);
      const edges: number[] = [];
      for (let b = 1; b < this.numBins; b++) {
        const idx = Math.min(vals.length - 1, Math.floor((b / this.numBins) * vals.length));
        edges.push(vals[idx]);
      }
      this.binEdges.push(edges);
      this.baselineProportions.push(this.computeProportions(vals, edges));
    }
  }

  private computeProportions(values: number[], edges: number[]): number[] {
    const counts = new Array<number>(this.numBins).fill(0);
    for (const v of values) {
      let bucket = edges.length;
      for (let i = 0; i < edges.length; i++) {
        if (v <= edges[i]) {
          bucket = i;
          break;
        }
      }
      counts[bucket]++;
    }
    const total = Math.max(1, values.length);
    const eps = 1e-6;
    return counts.map((c) => Math.max(eps, c / total));
  }

  evaluate(currentVectors: number[][]): PsiFeatureReport[] {
    if (currentVectors.length < 30) return [];
    const reports: PsiFeatureReport[] = [];

    for (let d = 0; d < this.featureNames.length; d++) {
      const featureName = this.featureNames[d];
      const edges = this.binEdges[d];
      // Skip binary one-hot indicators & constant columns whose degenerate quantile bins inflate PSI
      const uniqueEdges = new Set(edges).size;
      if (featureName.startsWith('type_') || uniqueEdges < 3) {
        continue;
      }

      const base = this.baselineProportions[d];
      const colVals = currentVectors.map((v) => v[d]);
      const curr = this.computeProportions(colVals, edges);

      let psi = 0;
      for (let b = 0; b < this.numBins; b++) {
        const p = base[b];
        const q = curr[b];
        psi += (q - p) * Math.log(q / p);
      }
      psi = Math.max(0, psi);

      const status: PsiFeatureReport['status'] =
        psi >= this.highThreshold
          ? 'Significant Shift'
          : psi >= this.moderateThreshold
            ? 'Moderate Shift'
            : 'Stable';

      reports.push({
        feature: featureName,
        psi: Number(psi.toFixed(4)),
        status,
        baselineBins: base.map((v) => Number(v.toFixed(4))),
        currentBins: curr.map((v) => Number(v.toFixed(4))),
      });
    }

    return reports.sort((a, b) => b.psi - a.psi);
  }
}
