import type { SerializedLayer, SerializedModel } from '../types.ts';

function randn(): number {
  const u = Math.max(1e-7, Math.random());
  const v = Math.max(1e-7, Math.random());
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

interface DenseLayer {
  rows: number; // output dim
  cols: number; // input dim
  weights: Float64Array; // [rows * cols]
  biases: Float64Array; // [rows]
  mW: Float64Array;
  vW: Float64Array;
  mB: Float64Array;
  vB: Float64Array;
  useTanh: boolean;
}

function createLayer(cols: number, rows: number, useTanh: boolean): DenseLayer {
  const scale = Math.sqrt(2.0 / (cols + rows));
  const weights = new Float64Array(rows * cols);
  for (let i = 0; i < weights.length; i++) {
    weights[i] = randn() * scale;
  }
  return {
    rows,
    cols,
    weights,
    biases: new Float64Array(rows),
    mW: new Float64Array(rows * cols),
    vW: new Float64Array(rows * cols),
    mB: new Float64Array(rows),
    vB: new Float64Array(rows),
    useTanh,
  };
}

function activate(x: number, useTanh: boolean): number {
  if (useTanh) return Math.tanh(x);
  return x > 0 ? x : 0.1 * x; // LeakyReLU
}

function activateGrad(pre: number, out: number, useTanh: boolean): number {
  if (useTanh) return 1 - out * out;
  return pre > 0 ? 1 : 0.1;
}

export interface TrainOptions {
  hiddenDim?: number;
  latentDim?: number;
  maskRatio?: number;
  learningRate?: number;
  epochs?: number;
  batchSize?: number;
  algorithm?: 'masked_autoencoder' | 'standard_autoencoder';
  onEpoch?: (epoch: number, trainLoss: number, valLoss: number) => void;
}

export interface ErrorStats {
  mean: number;
  std: number;
  median: number;
  mad: number;
  p95: number;
  p99: number;
}

export class MaskedAutoencoder {
  algorithm: 'masked_autoencoder' | 'standard_autoencoder';
  inputDim: number;
  hiddenDim: number;
  latentDim: number;
  maskRatio: number;
  learningRate: number;
  layers: DenseLayer[];
  private adamStep = 0;

  constructor(
    inputDim: number,
    hiddenDim = 16,
    latentDim = 8,
    maskRatio = 0.25,
    learningRate = 0.008,
    algorithm: 'masked_autoencoder' | 'standard_autoencoder' = 'masked_autoencoder',
    serialized?: SerializedModel,
  ) {
    this.algorithm = serialized?.algorithm ?? algorithm;
    this.inputDim = serialized?.inputDim ?? inputDim;
    this.hiddenDim = serialized?.hiddenDim ?? hiddenDim;
    this.latentDim = serialized?.latentDim ?? latentDim;
    this.maskRatio = this.algorithm === 'standard_autoencoder' ? 0 : (serialized?.maskRatio ?? maskRatio);
    this.learningRate = serialized?.learningRate ?? learningRate;

    if (serialized) {
      this.layers = serialized.layers.map((sl, idx) => {
        const useTanh = idx === 1;
        return {
          rows: sl.rows,
          cols: sl.cols,
          weights: new Float64Array(sl.weights),
          biases: new Float64Array(sl.biases),
          mW: new Float64Array(sl.weights.length),
          vW: new Float64Array(sl.weights.length),
          mB: new Float64Array(sl.biases.length),
          vB: new Float64Array(sl.biases.length),
          useTanh,
        };
      });
    } else {
      // Symmetric Encoder-Decoder MLP: input -> hidden -> latent(tanh) -> hidden -> input(linear)
      this.layers = [
        createLayer(this.inputDim, this.hiddenDim, false),
        createLayer(this.hiddenDim, this.latentDim, true),
        createLayer(this.latentDim, this.hiddenDim, false),
        createLayer(this.hiddenDim, this.inputDim, false),
      ];
    }
  }

  private forward(input: Float64Array): {
    pres: Float64Array[];
    acts: Float64Array[];
  } {
    const pres: Float64Array[] = [];
    const acts: Float64Array[] = [input];
    let current = input;

    for (let l = 0; l < this.layers.length; l++) {
      const layer = this.layers[l];
      const pre = new Float64Array(layer.rows);
      const act = new Float64Array(layer.rows);
      const isOutput = l === this.layers.length - 1;

      for (let r = 0; r < layer.rows; r++) {
        let sum = layer.biases[r];
        const rowOffset = r * layer.cols;
        for (let c = 0; c < layer.cols; c++) {
          sum += layer.weights[rowOffset + c] * current[c];
        }
        pre[r] = sum;
        act[r] = isOutput ? sum : activate(sum, layer.useTanh);
      }

      pres.push(pre);
      acts.push(act);
      current = act;
    }

    return { pres, acts };
  }

  private createMask(dim: number, ratio: number): Uint8Array {
    const mask = new Uint8Array(dim);
    if (ratio <= 0) return mask;
    let maskedCount = 0;
    for (let i = 0; i < dim; i++) {
      if (Math.random() < ratio) {
        mask[i] = 1;
        maskedCount++;
      }
    }
    if (maskedCount === 0) {
      mask[Math.floor(Math.random() * dim)] = 1;
    }
    return mask;
  }

  train(
    trainData: number[][],
    valData: number[][],
    opts: TrainOptions = {},
  ): { epoch: number; trainLoss: number; valLoss: number }[] {
    const epochs = opts.epochs ?? 28;
    const batchSize = Math.min(opts.batchSize ?? 32, trainData.length);
    const lr = opts.learningRate ?? this.learningRate;
    const beta1 = 0.9;
    const beta2 = 0.999;
    const eps = 1e-8;
    const history: { epoch: number; trainLoss: number; valLoss: number }[] = [];

    const indices = Array.from({ length: trainData.length }, (_, i) => i);

    for (let epoch = 1; epoch <= epochs; epoch++) {
      // Shuffle indices inside training split only (chronological boundary already preserved)
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = indices[i];
        indices[i] = indices[j];
        indices[j] = tmp;
      }

      let epochLoss = 0;
      let sampleTotal = 0;

      for (let start = 0; start < indices.length; start += batchSize) {
        const end = Math.min(start + batchSize, indices.length);
        const curBatch = end - start;

        const gW = this.layers.map((l) => new Float64Array(l.weights.length));
        const gB = this.layers.map((l) => new Float64Array(l.biases.length));

        for (let bi = start; bi < end; bi++) {
          const xArr = trainData[indices[bi]];
          const x = Float64Array.from(xArr);
          const mask = this.createMask(this.inputDim, this.maskRatio);
          const xMasked = new Float64Array(this.inputDim);
          let maskCount = 0;
          for (let d = 0; d < this.inputDim; d++) {
            if (mask[d] === 1) {
              xMasked[d] = 0; // Mask token = zero in z-scored feature space (feature mean)
              maskCount++;
            } else {
              xMasked[d] = x[d];
            }
          }

          const { pres, acts } = this.forward(xMasked);
          const output = acts[acts.length - 1];
          const denom = this.maskRatio > 0 ? Math.max(1, maskCount) : this.inputDim;

          let sampleLoss = 0;
          let delta = new Float64Array(this.inputDim);
          for (let d = 0; d < this.inputDim; d++) {
            const active = this.maskRatio > 0 ? mask[d] === 1 : true;
            if (active) {
              const diff = output[d] - x[d];
              sampleLoss += diff * diff;
              delta[d] = (2 * diff) / denom;
            }
          }
          epochLoss += sampleLoss / denom;
          sampleTotal++;

          // Backpropagation
          for (let l = this.layers.length - 1; l >= 0; l--) {
            const layer = this.layers[l];
            const prevAct = acts[l];
            const gradW = gW[l];
            const gradB = gB[l];

            for (let r = 0; r < layer.rows; r++) {
              const d = delta[r];
              gradB[r] += d;
              const rowOffset = r * layer.cols;
              for (let c = 0; c < layer.cols; c++) {
                gradW[rowOffset + c] += d * prevAct[c];
              }
            }

            if (l > 0) {
              const prevLayer = this.layers[l - 1];
              const prevPre = pres[l - 1];
              const prevOut = acts[l];
              const nextDelta = new Float64Array(layer.cols);
              for (let c = 0; c < layer.cols; c++) {
                let sum = 0;
                for (let r = 0; r < layer.rows; r++) {
                  sum += layer.weights[r * layer.cols + c] * delta[r];
                }
                nextDelta[c] = sum * activateGrad(prevPre[c], prevOut[c], prevLayer.useTanh);
              }
              delta = nextDelta;
            }
          }
        }

        // Adam update step
        this.adamStep++;
        const bc1 = 1 - Math.pow(beta1, this.adamStep);
        const bc2 = 1 - Math.pow(beta2, this.adamStep);

        for (let l = 0; l < this.layers.length; l++) {
          const layer = this.layers[l];
          const gradW = gW[l];
          const gradB = gB[l];
          const invB = 1 / curBatch;

          for (let i = 0; i < layer.weights.length; i++) {
            const g = Math.max(-5, Math.min(5, gradW[i] * invB));
            layer.mW[i] = beta1 * layer.mW[i] + (1 - beta1) * g;
            layer.vW[i] = beta2 * layer.vW[i] + (1 - beta2) * g * g;
            const mHat = layer.mW[i] / bc1;
            const vHat = layer.vW[i] / bc2;
            layer.weights[i] -= (lr * mHat) / (Math.sqrt(vHat) + eps);
          }
          for (let i = 0; i < layer.biases.length; i++) {
            const g = Math.max(-5, Math.min(5, gradB[i] * invB));
            layer.mB[i] = beta1 * layer.mB[i] + (1 - beta1) * g;
            layer.vB[i] = beta2 * layer.vB[i] + (1 - beta2) * g * g;
            const mHat = layer.mB[i] / bc1;
            const vHat = layer.vB[i] / bc2;
            layer.biases[i] -= (lr * mHat) / (Math.sqrt(vHat) + eps);
          }
        }
      }

      const trainLoss = sampleTotal > 0 ? epochLoss / sampleTotal : 0;
      const valLoss =
        valData.length > 0
          ? valData.reduce((acc, row) => acc + this.scoreVector(row).error, 0) / valData.length
          : trainLoss;

      history.push({ epoch, trainLoss, valLoss });
      opts.onEpoch?.(epoch, trainLoss, valLoss);
    }

    return history;
  }

  /**
   * Deterministic inference reconstruction scoring:
   * For Masked Autoencoder, uses structured round-robin masking passes so every
   * feature is reconstructed strictly from the remaining context (zero leakage).
   * For Standard Autoencoder, computes full unmasked MSE reconstruction error.
   */
  scoreVector(vector: number[]): {
    error: number;
    perFeatureError: number[];
    reconstructed: number[];
  } {
    const dim = this.inputDim;
    const perFeatureError = new Array<number>(dim).fill(0);
    const reconstructed = new Array<number>(dim).fill(0);

    if (this.algorithm === 'standard_autoencoder' || this.maskRatio <= 0) {
      const { acts } = this.forward(Float64Array.from(vector));
      const out = acts[acts.length - 1];
      let sum = 0;
      for (let d = 0; d < dim; d++) {
        reconstructed[d] = out[d];
        const sq = (out[d] - vector[d]) ** 2;
        perFeatureError[d] = sq;
        sum += sq;
      }
      return { error: sum / dim, perFeatureError, reconstructed };
    }

    // 4 deterministic complementary mask folds covering every feature exactly once
    const numFolds = Math.min(4, dim);
    let totalErr = 0;
    for (let fold = 0; fold < numFolds; fold++) {
      const xMasked = Float64Array.from(vector);
      const maskedIdx: number[] = [];
      for (let d = fold; d < dim; d += numFolds) {
        xMasked[d] = 0;
        maskedIdx.push(d);
      }
      const { acts } = this.forward(xMasked);
      const out = acts[acts.length - 1];
      for (const d of maskedIdx) {
        reconstructed[d] = out[d];
        const sq = (out[d] - vector[d]) ** 2;
        perFeatureError[d] = sq;
        totalErr += sq;
      }
    }

    return {
      error: totalErr / dim,
      perFeatureError,
      reconstructed,
    };
  }

  serialize(): SerializedModel {
    const layers: SerializedLayer[] = this.layers.map((l) => ({
      rows: l.rows,
      cols: l.cols,
      weights: Array.from(l.weights),
      biases: Array.from(l.biases),
    }));
    return {
      algorithm: this.algorithm,
      inputDim: this.inputDim,
      hiddenDim: this.hiddenDim,
      latentDim: this.latentDim,
      maskRatio: this.maskRatio,
      learningRate: this.learningRate,
      layers,
    };
  }

  clone(): MaskedAutoencoder {
    return new MaskedAutoencoder(
      this.inputDim,
      this.hiddenDim,
      this.latentDim,
      this.maskRatio,
      this.learningRate,
      this.algorithm,
      this.serialize(),
    );
  }
}

export function computeErrorStats(errors: number[]): ErrorStats {
  if (errors.length === 0) {
    return { mean: 0, std: 0, median: 0, mad: 0, p95: 0, p99: 0 };
  }
  const sorted = [...errors].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  const variance = sorted.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  const std = Math.sqrt(variance);
  const med = n % 2 === 0 ? (sorted[n / 2 - 1] + sorted[n / 2]) / 2 : sorted[Math.floor(n / 2)];
  const absDevs = sorted.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  const mad =
    n % 2 === 0 ? (absDevs[n / 2 - 1] + absDevs[n / 2]) / 2 : absDevs[Math.floor(n / 2)];
  const pct = (p: number) => sorted[Math.min(n - 1, Math.floor(p * n))];
  return {
    mean,
    std,
    median: med,
    mad: mad > 1e-6 ? mad : std * 0.6745,
    p95: pct(0.95),
    p99: pct(0.99),
  };
}

export function calibrateThreshold(
  stats: ErrorStats,
  method: 'quantile_95' | 'quantile_99' | 'mad_3' = 'quantile_95',
): number {
  if (method === 'quantile_99') return Math.max(0.05, stats.p99);
  if (method === 'mad_3') return Math.max(0.05, stats.median + 3 * 1.4826 * stats.mad);
  return Math.max(0.05, stats.p95);
}
