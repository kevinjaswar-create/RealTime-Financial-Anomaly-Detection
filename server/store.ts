import fs from 'fs';
import path from 'path';
import type {
  AdaptationRecord,
  AlertItem,
  AlertStatus,
  AuditLogItem,
  BufferSample,
  ColumnMapping,
  DatasetInfo,
  DriftEvent,
  DriftScenario,
  EvaluationRun,
  LocalUserRecord,
  ModelVersion,
  PredictionResult,
  PreprocessedRecord,
  PreprocessingConfig,
  PsiFeatureReport,
  RawTransaction,
  RiskBandConfig,
  RiskLevel,
  UserRole,
} from './types.ts';
import { runFullBenchmark } from './ml/baselines.ts';
import { AdwinDetector, PsiMonitor } from './ml/drift.ts';
import {
  MaskedAutoencoder,
  calibrateThreshold,
  computeErrorStats,
} from './ml/maskedAutoencoder.ts';
import {
  fitAndTransformDataset,
  inspectCsv,
  parseCsvTransactions,
  transformSingle,
} from './ml/preprocessor.ts';
import { generateSyntheticDataset } from './ml/synthetic.ts';

export type BroadcastFn = (event: string, payload: unknown) => void;

interface PersistedState {
  localUsers: LocalUserRecord[];
  roleOverrides: Record<string, UserRole>;
  datasets: DatasetInfo[];
  activeDatasetId: string | null;
  prepConfig: PreprocessingConfig | null;
  records: PreprocessedRecord[];
  models: ModelVersion[];
  activeModelId: string | null;
  predictions: PredictionResult[];
  driftEvents: DriftEvent[];
  psiReports: PsiFeatureReport[];
  bufferSamples: BufferSample[];
  adaptations: AdaptationRecord[];
  alerts: AlertItem[];
  evaluations: EvaluationRun[];
  auditLogs: AuditLogItem[];
  riskConfig: RiskBandConfig;
  driftConfig: {
    adwinDelta: number;
    adwinMinWindow: number;
    psiModerate: number;
    psiHigh: number;
  };
  streamCursor: number;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_PATH = path.join(DATA_DIR, 'sentinel_state.json');

export class SentinelStore {
  state: PersistedState;
  private adwin: AdwinDetector;
  private psiMonitor: PsiMonitor | null = null;
  private activeModelInstance: MaskedAutoencoder | null = null;
  private broadcast: BroadcastFn = () => {};
  private saveTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.state = {
      localUsers: [],
      roleOverrides: {},
      datasets: [],
      activeDatasetId: null,
      prepConfig: null,
      records: [],
      models: [],
      activeModelId: null,
      predictions: [],
      driftEvents: [],
      psiReports: [],
      bufferSamples: [],
      adaptations: [],
      alerts: [],
      evaluations: [],
      auditLogs: [],
      riskConfig: {
        mediumMultiplier: 0.78,
        highMultiplier: 1.0,
        criticalMultiplier: 1.6,
      },
      driftConfig: {
        adwinDelta: 0.004,
        adwinMinWindow: 20,
        psiModerate: 0.1,
        psiHigh: 0.2,
      },
      streamCursor: 0,
    };

    this.adwin = new AdwinDetector(
      this.state.driftConfig.adwinDelta,
      this.state.driftConfig.adwinMinWindow,
      360,
    );

    this.loadFromDisk();
  }

  setBroadcast(fn: BroadcastFn) {
    this.broadcast = fn;
  }

  private loadFromDisk() {
    try {
      if (!fs.existsSync(STATE_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8'));
      this.state = { ...this.state, ...raw };
      this.adwin = new AdwinDetector(
        this.state.driftConfig.adwinDelta,
        this.state.driftConfig.adwinMinWindow,
        360,
      );
      this.hydrateRuntime();
    } catch (err) {
      console.error('Failed to load saved SentinelSSL state:', err);
    }
  }

  private hydrateRuntime() {
    const active = this.state.models.find((m) => m.id === this.state.activeModelId);
    if (active) {
      this.activeModelInstance = new MaskedAutoencoder(
        active.inputDim,
        active.hiddenDim,
        active.latentDim,
        active.maskRatio,
        active.learningRate,
        active.algorithm,
        active.weights,
      );
    }
    if (this.state.prepConfig && this.state.records.length > 0) {
      const trainVecs = this.state.records
        .filter((r) => r.split === 'train')
        .map((r) => r.vector);
      if (trainVecs.length > 0) {
        this.psiMonitor = new PsiMonitor(
          this.state.prepConfig.featureNames,
          trainVecs,
          8,
          this.state.driftConfig.psiModerate,
          this.state.driftConfig.psiHigh,
        );
      }
    }
  }

  scheduleSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try {
        if (!fs.existsSync(DATA_DIR)) {
          fs.mkdirSync(DATA_DIR, { recursive: true });
        }
        // Keep bounded history slices so disk footprint stays lean
        const snapshot: PersistedState = {
          ...this.state,
          predictions: this.state.predictions.slice(-1500),
          auditLogs: this.state.auditLogs.slice(-500),
          alerts: this.state.alerts.slice(-500),
          driftEvents: this.state.driftEvents.slice(-200),
          bufferSamples: this.state.bufferSamples.slice(-400),
        };
        fs.writeFileSync(STATE_PATH, JSON.stringify(snapshot), 'utf-8');
      } catch (err) {
        console.error('Failed to persist SentinelSSL state:', err);
      }
    }, 350);
  }

  logAudit(actor: { uid: string; email: string; role: UserRole }, action: string, entityType: string, entityId: string, details: string) {
    const item: AuditLogItem = {
      id: `AUD-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      actorUid: actor.uid,
      actorEmail: actor.email,
      actorRole: actor.role,
      action,
      entityType,
      entityId,
      details: details.slice(0, 500),
      createdAt: new Date().toISOString(),
    };
    this.state.auditLogs.push(item);
    if (this.state.auditLogs.length > 500) this.state.auditLogs.shift();
    this.scheduleSave();
    this.broadcast('audit:created', item);
    return item;
  }

  classifyRisk(error: number, threshold: number): RiskLevel {
    const { mediumMultiplier, highMultiplier, criticalMultiplier } = this.state.riskConfig;
    if (error >= threshold * criticalMultiplier) return 'Critical';
    if (error >= threshold * highMultiplier) return 'High';
    if (error >= threshold * mediumMultiplier) return 'Medium';
    return 'Low';
  }

  ingestCsv(
    name: string,
    csvText: string,
    mapping: ColumnMapping | undefined,
    actor: { uid: string; email: string; role: UserRole },
    sourceType: 'uploaded' | 'synthetic' = 'uploaded',
    scenario?: DriftScenario,
  ): { dataset: DatasetInfo; config: PreprocessingConfig } {
    const inspection = inspectCsv(csvText);
    const activeMap = mapping ?? inspection.suggestedMapping;
    const parsed = parseCsvTransactions(csvText, activeMap);

    const datasetId = `DS-${Date.now()}`;
    const { config, records } = fitAndTransformDataset(
      datasetId,
      parsed.transactions,
      parsed.missingValues,
      parsed.duplicateCount,
      parsed.invalidRowCount,
    );

    const labeled = parsed.transactions.filter((t) => t.label !== undefined);
    const fraudCount = labeled.filter((t) => t.label === 1).length;

    const dataset: DatasetInfo = {
      id: datasetId,
      name: name.slice(0, 120),
      sourceType,
      scenario,
      isControlledDrift: sourceType === 'synthetic' && scenario !== 'stable',
      rowCount: inspection.rowCount,
      validRowCount: parsed.transactions.length,
      invalidRowCount: parsed.invalidRowCount,
      duplicateCount: parsed.duplicateCount,
      labeledCount: labeled.length,
      fraudCount,
      imbalanceRatio: labeled.length > 0 ? Number((fraudCount / labeled.length).toFixed(4)) : 0,
      featureNames: config.featureNames,
      columns: inspection.columns,
      mapping: activeMap,
      splitSummary: {
        train: config.splitBoundaries.trainCount,
        val: config.splitBoundaries.valCount,
        test: config.splitBoundaries.testCount,
      },
      missingValues: parsed.missingValues,
      uploadedBy: actor.email,
      createdAt: new Date().toISOString(),
    };

    this.state.datasets.unshift(dataset);
    this.state.activeDatasetId = datasetId;
    this.state.prepConfig = config;
    this.state.records = records;
    this.state.streamCursor = 0;

    // Reset live monitoring windows cleanly for the new dataset
    this.state.predictions = [];
    this.state.driftEvents = [];
    this.state.psiReports = [];
    this.state.bufferSamples = [];
    this.adwin.reset();

    const trainVecs = records.filter((r) => r.split === 'train').map((r) => r.vector);
    this.psiMonitor = new PsiMonitor(
      config.featureNames,
      trainVecs,
      8,
      this.state.driftConfig.psiModerate,
      this.state.driftConfig.psiHigh,
    );

    // Seed replay memory with clean chronological training tail
    const tail = records.filter((r) => r.split === 'train').slice(-80);
    for (const r of tail) {
      this.state.bufferSamples.push({
        id: `BUF-REP-${r.id}`,
        transactionId: r.id,
        step: r.step,
        vector: r.vector,
        reconstructionError: 0,
        anomalyScore: 0,
        tier: 'replay',
        selectionReason: 'Initial training split reservoir baseline',
        confirmedByAnalyst: false,
        addedAt: new Date().toISOString(),
      });
    }

    this.logAudit(
      actor,
      sourceType === 'synthetic' ? 'DATASET_GENERATED_SYNTHETIC' : 'DATASET_UPLOADED',
      'dataset',
      datasetId,
      `${dataset.name} (${dataset.validRowCount} valid rows, ${dataset.featureNames.length} features, fit-on-train only)`,
    );
    this.broadcast('dataset:updated', { dataset, prepConfig: config });
    this.scheduleSave();
    return { dataset, config };
  }

  generateSynthetic(
    scenario: DriftScenario,
    rows: number,
    actor: { uid: string; email: string; role: UserRole },
  ) {
    const clampedRows = Math.max(200, Math.min(2400, Math.floor(rows)));
    const { csvText } = generateSyntheticDataset(scenario, clampedRows, 42 + scenario.length * 17);
    const labelMap: Record<DriftScenario, string> = {
      stable: 'Stable Behaviour',
      abrupt: 'Abrupt Concept Drift',
      gradual: 'Gradual Concept Drift',
      recurring: 'Recurring Concept Drift',
      anomalies_during_drift: 'Anomalies During Drift',
    };
    return this.ingestCsv(
      `Synthetic PaySim — ${labelMap[scenario]} (${clampedRows} rows)`,
      csvText,
      undefined,
      actor,
      'synthetic',
      scenario,
    );
  }

  trainModel(
    opts: {
      hiddenDim?: number;
      latentDim?: number;
      maskRatio?: number;
      learningRate?: number;
      epochs?: number;
      calibrationMethod?: 'quantile_95' | 'quantile_99' | 'mad_3';
      algorithm?: 'masked_autoencoder' | 'standard_autoencoder';
    },
    actor: { uid: string; email: string; role: UserRole },
  ): ModelVersion {
    if (!this.state.prepConfig || this.state.records.length === 0) {
      throw new Error('Upload or generate a dataset before training the self-supervised model.');
    }

    const trainVecs = this.state.records.filter((r) => r.split === 'train').map((r) => r.vector);
    const valVecs = this.state.records.filter((r) => r.split === 'val').map((r) => r.vector);
    if (trainVecs.length < 10 || valVecs.length < 5) {
      throw new Error('Dataset splits are too small for training (need at least 10 train and 5 validation rows).');
    }
    const inputDim = this.state.prepConfig.featureNames.length;
    const algorithm = opts.algorithm ?? 'masked_autoencoder';
    const hiddenDim = Math.max(6, Math.min(48, Math.floor(opts.hiddenDim ?? 16)));
    const latentDim = Math.max(3, Math.min(24, Math.floor(opts.latentDim ?? 8)));
    const maskRatio = algorithm === 'standard_autoencoder' ? 0 : Math.max(0.1, Math.min(0.6, opts.maskRatio ?? 0.25));
    const learningRate = Math.max(0.0005, Math.min(0.05, opts.learningRate ?? 0.008));
    const epochs = Math.max(5, Math.min(60, Math.floor(opts.epochs ?? 24)));
    const calibrationMethod = opts.calibrationMethod ?? 'quantile_95';

    const model = new MaskedAutoencoder(
      inputDim,
      hiddenDim,
      latentDim,
      maskRatio,
      learningRate,
      algorithm,
    );

    const lossHistory = model.train(trainVecs, valVecs, {
      epochs,
      batchSize: 32,
      learningRate,
      onEpoch: (epoch, trainLoss, valLoss) => {
        this.broadcast('training:progress', {
          epoch,
          totalEpochs: epochs,
          trainLoss: Number(trainLoss.toFixed(5)),
          valLoss: Number(valLoss.toFixed(5)),
        });
      },
    });

    const valErrors = valVecs.map((v) => model.scoreVector(v).error);
    const valStats = computeErrorStats(valErrors);
    const threshold = calibrateThreshold(valStats, calibrationMethod);
    const versionNum = this.state.models.length + 1;
    const modelId = `MDL-${Date.now()}`;
    const lastLoss = lossHistory[lossHistory.length - 1] ?? { trainLoss: 0, valLoss: 0 };

    // Archive previous active model
    for (const m of this.state.models) {
      if (m.status === 'active') m.status = 'archived';
    }

    const versionRecord: ModelVersion = {
      id: modelId,
      version: `v${versionNum}.0.0`,
      datasetId: this.state.activeDatasetId ?? 'unknown',
      algorithm,
      inputDim,
      hiddenDim,
      latentDim,
      maskRatio,
      learningRate,
      epochs,
      lossHistory,
      trainLoss: Number(lastLoss.trainLoss.toFixed(5)),
      valLoss: Number(lastLoss.valLoss.toFixed(5)),
      threshold: Number(threshold.toFixed(5)),
      calibrationMethod,
      valErrorStats: {
        mean: Number(valStats.mean.toFixed(5)),
        std: Number(valStats.std.toFixed(5)),
        median: Number(valStats.median.toFixed(5)),
        mad: Number(valStats.mad.toFixed(5)),
        p95: Number(valStats.p95.toFixed(5)),
        p99: Number(valStats.p99.toFixed(5)),
      },
      status: 'active',
      trainedWithoutLabels: true,
      createdAt: new Date().toISOString(),
      weights: model.serialize(),
    };

    this.state.models.unshift(versionRecord);
    this.state.activeModelId = modelId;
    this.activeModelInstance = model;

    this.logAudit(
      actor,
      'MODEL_TRAINED',
      'model',
      modelId,
      `${versionRecord.version} (${algorithm}, mask=${maskRatio}, valLoss=${versionRecord.valLoss}, thr=${versionRecord.threshold}, NO labels used)`,
    );
    this.broadcast('model:updated', this.stripWeights(versionRecord));
    this.scheduleSave();
    return versionRecord;
  }

  activateModel(modelId: string, actor: { uid: string; email: string; role: UserRole }) {
    const found = this.state.models.find((m) => m.id === modelId);
    if (!found) throw new Error('Model version not found.');
    for (const m of this.state.models) {
      if (m.status === 'active') m.status = 'archived';
    }
    found.status = 'active';
    this.state.activeModelId = found.id;
    this.activeModelInstance = new MaskedAutoencoder(
      found.inputDim,
      found.hiddenDim,
      found.latentDim,
      found.maskRatio,
      found.learningRate,
      found.algorithm,
      found.weights,
    );
    this.logAudit(actor, 'MODEL_ACTIVATED', 'model', found.id, `Activated checkpoint ${found.version}`);
    this.broadcast('model:updated', this.stripWeights(found));
    this.scheduleSave();
    return found;
  }

  scoreVectorRecord(
    rec: PreprocessedRecord,
    updateMonitors = true,
  ): { prediction: PredictionResult; alert?: AlertItem; driftEvent?: DriftEvent } {
    const activeMeta = this.state.models.find((m) => m.id === this.state.activeModelId);
    if (!activeMeta || !this.activeModelInstance || !this.state.prepConfig) {
      throw new Error('No active trained self-supervised model available.');
    }

    const t0 = performance.now();
    const { error, perFeatureError, reconstructed } = this.activeModelInstance.scoreVector(rec.vector);
    const latencyMs = Math.max(0.02, performance.now() - t0);

    // Calibrated anomaly score normalized relative to threshold (1.0 = threshold boundary; NOT fraud probability)
    const anomalyScore = Number((error / Math.max(1e-4, activeMeta.threshold)).toFixed(4));
    const riskLevel = this.classifyRisk(error, activeMeta.threshold);
    const flagged = riskLevel === 'High' || riskLevel === 'Critical';

    const featureErrors = this.state.prepConfig.featureNames
      .map((feature, i) => ({
        feature,
        error: Number(perFeatureError[i].toFixed(4)),
        actual: Number(rec.vector[i].toFixed(4)),
        reconstructed: Number(reconstructed[i].toFixed(4)),
      }))
      .sort((a, b) => b.error - a.error);

    const prediction: PredictionResult = {
      id: `PRD-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      transactionId: rec.id,
      step: rec.step,
      modelVersionId: activeMeta.id,
      modelVersion: activeMeta.version,
      reconstructionError: Number(error.toFixed(5)),
      anomalyScore,
      threshold: activeMeta.threshold,
      riskLevel,
      flagged,
      labelForEvalOnly: rec.rawSummary.label,
      featureErrors,
      amount: rec.rawSummary.amount,
      type: rec.rawSummary.type,
      latencyMs: Number(latencyMs.toFixed(3)),
      analyzedAt: new Date().toISOString(),
    };

    let alert: AlertItem | undefined;
    let driftEvent: DriftEvent | undefined;

    if (updateMonitors) {
      this.state.predictions.push(prediction);
      if (this.state.predictions.length > 1500) this.state.predictions.shift();

      // Safe conservative trusted-buffer selection policy (strictly below 0.65x threshold)
      if (error <= activeMeta.threshold * 0.65) {
        this.state.bufferSamples.push({
          id: `BUF-TR-${rec.id}`,
          transactionId: rec.id,
          step: rec.step,
          vector: rec.vector,
          reconstructionError: prediction.reconstructionError,
          anomalyScore,
          tier: 'trusted',
          selectionReason: 'Low reconstruction error (<= 0.65x threshold)',
          confirmedByAnalyst: false,
          addedAt: new Date().toISOString(),
        });
        if (this.state.bufferSamples.length > 420) {
          const dropIdx = this.state.bufferSamples.findIndex((b) => b.tier === 'trusted' && !b.confirmedByAnalyst);
          if (dropIdx !== -1) this.state.bufferSamples.splice(dropIdx, 1);
        }
      }

      if (flagged) {
        alert = {
          id: `ALT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          transactionId: rec.id,
          predictionId: prediction.id,
          step: rec.step,
          amount: rec.rawSummary.amount,
          type: rec.rawSummary.type,
          anomalyScore,
          reconstructionError: prediction.reconstructionError,
          threshold: activeMeta.threshold,
          riskLevel,
          status: 'Open',
          modelVersion: activeMeta.version,
          reviewNotes: '',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        this.state.alerts.unshift(alert);
        if (this.state.alerts.length > 500) this.state.alerts.pop();
        this.broadcast('alert:created', alert);
      }

      // ADWIN streaming update on reconstruction error
      const adwinRes = this.adwin.update(error, rec.step);
      if (adwinRes.drifted && adwinRes.event) {
        driftEvent = adwinRes.event;
        this.state.driftEvents.unshift(driftEvent);
        this.broadcast('drift:detected', driftEvent);
      }

      // Periodic PSI check on sliding recent window (never triggered by a single point)
      if (this.psiMonitor && this.state.predictions.length % 15 === 0) {
        const recentTxIds = new Set(this.state.predictions.slice(-120).map((p) => p.transactionId));
        const recentVecs = this.state.records
          .filter((r) => recentTxIds.has(r.id))
          .map((r) => r.vector);
        if (recentVecs.length >= 30) {
          const reports = this.psiMonitor.evaluate(recentVecs);
          this.state.psiReports = reports;
          const worst = reports[0];
          const lastPsiTime = this.state.driftEvents.find((e) => e.detector === 'PSI')?.detectedAt;
          const recentPsiExists =
            lastPsiTime && Date.now() - new Date(lastPsiTime).getTime() < 2000;
          if (worst && worst.psi >= this.state.driftConfig.psiHigh && !recentPsiExists && !driftEvent) {
            driftEvent = {
              id: `DRIFT-PSI-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
              detector: 'PSI',
              target: worst.feature,
              statistic: worst.psi,
              threshold: this.state.driftConfig.psiHigh,
              severity: worst.psi >= this.state.driftConfig.psiHigh * 1.6 ? 'High' : 'Moderate',
              windowSize: recentVecs.length,
              sampleStep: rec.step,
              description: `Feature "${worst.feature}" distribution shifted (PSI=${worst.psi.toFixed(3)} >= ${this.state.driftConfig.psiHigh.toFixed(2)}) over last ${recentVecs.length} transactions.`,
              status: 'Detected',
              detectedAt: new Date().toISOString(),
            };
            this.state.driftEvents.unshift(driftEvent);
            this.broadcast('drift:detected', driftEvent);
          }
        }
      }

      this.broadcast('transaction:scored', prediction);
    }

    return { prediction, alert, driftEvent };
  }

  scoreCustomTransaction(txInput: RawTransaction): PredictionResult {
    if (!this.state.prepConfig || !this.activeModelInstance) {
      throw new Error('Dataset preprocessor and trained model are required.');
    }
    const vec = transformSingle(txInput, this.state.prepConfig);
    const rec: PreprocessedRecord = {
      id: txInput.id || `LIVE-${Date.now()}`,
      step: txInput.step,
      split: 'test',
      vector: vec,
      rawSummary: {
        amount: txInput.amount,
        type: txInput.type,
        oldbalanceOrg: txInput.oldbalanceOrg,
        newbalanceOrig: txInput.newbalanceOrig,
        oldbalanceDest: txInput.oldbalanceDest,
        newbalanceDest: txInput.newbalanceDest,
      },
    };
    const { prediction } = this.scoreVectorRecord(rec, true);
    this.scheduleSave();
    return prediction;
  }

  resetStream() {
    this.state.streamCursor = 0;
    this.state.predictions = [];
    this.state.driftEvents = [];
    this.state.psiReports = [];
    this.adwin.reset();
    this.scheduleSave();
  }

  applyDriftConfig() {
    this.adwin.delta = this.state.driftConfig.adwinDelta;
    this.adwin.minWindowLength = this.state.driftConfig.adwinMinWindow;
    if (this.psiMonitor) {
      this.psiMonitor.moderateThreshold = this.state.driftConfig.psiModerate;
      this.psiMonitor.highThreshold = this.state.driftConfig.psiHigh;
    }
    this.scheduleSave();
  }

  scoreTestBatch(count = 60): {
    processed: number;
    flaggedCount: number;
    driftEventsCount: number;
    remaining: number;
  } {
    const testRecords = this.state.records.filter((r) => r.split === 'test');
    if (testRecords.length === 0) {
      throw new Error('No test split transactions available.');
    }
    if (this.state.streamCursor >= testRecords.length) {
      return {
        processed: 0,
        flaggedCount: 0,
        driftEventsCount: 0,
        remaining: 0,
      };
    }
    const start = this.state.streamCursor;
    const end = Math.min(testRecords.length, start + Math.max(1, Math.min(400, count)));
    let flaggedCount = 0;
    let driftEventsCount = 0;

    for (let i = start; i < end; i++) {
      const { prediction, driftEvent } = this.scoreVectorRecord(testRecords[i], true);
      if (prediction.flagged) flaggedCount++;
      if (driftEvent) driftEventsCount++;
    }

    this.state.streamCursor = end;
    this.scheduleSave();

    return {
      processed: end - start,
      flaggedCount,
      driftEventsCount,
      remaining: Math.max(0, testRecords.length - this.state.streamCursor),
    };
  }

  runAdaptiveUpdate(
    actor: { uid: string; email: string; role: UserRole },
    triggerDriftId?: string,
    maxRetentionDegradation = 1.45,
  ): AdaptationRecord {
    const baseMeta = this.state.models.find((m) => m.id === this.state.activeModelId);
    if (!baseMeta || !this.activeModelInstance || !this.state.prepConfig) {
      throw new Error('An active trained model is required before adaptation.');
    }

    const trusted = this.state.bufferSamples.filter((s) => s.tier === 'trusted');
    const replay = this.state.bufferSamples.filter((s) => s.tier === 'replay');
    if (trusted.length < 10) {
      throw new Error('Insufficient trusted buffer samples (need at least 10 low-error transactions).');
    }

    const adaptVecs = trusted.slice(-100).map((s) => s.vector);
    const replayVecs = replay.slice(-80).map((s) => s.vector);
    const trainingMix = [...adaptVecs, ...replayVecs];

    const holdoutAdapt = adaptVecs.slice(-Math.max(8, Math.floor(adaptVecs.length * 0.3)));
    const holdoutReplay = replayVecs.length > 0 ? replayVecs.slice(-Math.max(8, Math.floor(replayVecs.length * 0.4))) : holdoutAdapt;

    const avgLoss = (model: MaskedAutoencoder, data: number[][]) =>
      data.reduce((a, r) => a + model.scoreVector(r).error, 0) / Math.max(1, data.length);

    const beforeAdaptLoss = avgLoss(this.activeModelInstance, holdoutAdapt);
    const beforeReplayLoss = avgLoss(this.activeModelInstance, holdoutReplay);

    const candidate = this.activeModelInstance.clone();
    const lossHistory = candidate.train(trainingMix, holdoutAdapt, {
      epochs: 10,
      batchSize: 24,
      learningRate: Math.max(0.002, baseMeta.learningRate * 0.5),
    });

    const afterAdaptLoss = avgLoss(candidate, holdoutAdapt);
    const afterReplayLoss = avgLoss(candidate, holdoutReplay);

    const calibPool = replayVecs.length > 0 ? [...holdoutAdapt, ...holdoutReplay] : holdoutAdapt;
    const replayStats = computeErrorStats(calibPool.map((v) => candidate.scoreVector(v).error));
    const afterThreshold = Math.max(
      baseMeta.threshold * 0.9,
      calibrateThreshold(replayStats, baseMeta.calibrationMethod),
    );

    const noCatastrophicForgetting = afterReplayLoss <= beforeReplayLoss * maxRetentionDegradation;
    const adaptedImproved = afterAdaptLoss <= beforeAdaptLoss * 1.05;
    const promote = noCatastrophicForgetting && adaptedImproved;

    const versionNum = this.state.models.length + 1;
    const candidateId = `MDL-${Date.now()}`;
    const candidateVersionName = `v${versionNum}.0.0-adapt`;
    const lastLoss = lossHistory[lossHistory.length - 1] ?? { trainLoss: 0, valLoss: 0 };

    const candidateMeta: ModelVersion = {
      id: candidateId,
      version: candidateVersionName,
      datasetId: baseMeta.datasetId,
      algorithm: baseMeta.algorithm,
      parentVersionId: baseMeta.id,
      inputDim: baseMeta.inputDim,
      hiddenDim: baseMeta.hiddenDim,
      latentDim: baseMeta.latentDim,
      maskRatio: baseMeta.maskRatio,
      learningRate: baseMeta.learningRate * 0.5,
      epochs: 10,
      lossHistory,
      trainLoss: Number(lastLoss.trainLoss.toFixed(5)),
      valLoss: Number(afterAdaptLoss.toFixed(5)),
      threshold: Number(afterThreshold.toFixed(5)),
      calibrationMethod: baseMeta.calibrationMethod,
      valErrorStats: {
        mean: Number(replayStats.mean.toFixed(5)),
        std: Number(replayStats.std.toFixed(5)),
        median: Number(replayStats.median.toFixed(5)),
        mad: Number(replayStats.mad.toFixed(5)),
        p95: Number(replayStats.p95.toFixed(5)),
        p99: Number(replayStats.p99.toFixed(5)),
      },
      status: promote ? 'active' : 'rejected',
      trainedWithoutLabels: true,
      createdAt: new Date().toISOString(),
      weights: candidate.serialize(),
    };

    if (promote) {
      baseMeta.status = 'archived';
      this.state.models.unshift(candidateMeta);
      this.state.activeModelId = candidateId;
      this.activeModelInstance = candidate;
      this.adwin.reset();
      if (this.psiMonitor) {
        this.psiMonitor.fitBaseline(trainingMix);
      }
      if (triggerDriftId) {
        const de = this.state.driftEvents.find((d) => d.id === triggerDriftId);
        if (de) {
          de.status = 'Adapted';
          de.handledByAdaptationId = candidateId;
        }
      }
    } else {
      this.state.models.unshift(candidateMeta);
    }

    const record: AdaptationRecord = {
      id: `ADP-${Date.now()}`,
      baseVersionId: baseMeta.id,
      baseVersion: baseMeta.version,
      candidateVersionId: candidateId,
      candidateVersion: candidateVersionName,
      triggerDriftId,
      trustedSampleCount: adaptVecs.length,
      replaySampleCount: replayVecs.length,
      beforeReplayLoss: Number(beforeReplayLoss.toFixed(5)),
      afterReplayLoss: Number(afterReplayLoss.toFixed(5)),
      beforeAdaptLoss: Number(beforeAdaptLoss.toFixed(5)),
      afterAdaptLoss: Number(afterAdaptLoss.toFixed(5)),
      beforeThreshold: baseMeta.threshold,
      afterThreshold: Number(afterThreshold.toFixed(5)),
      result: promote ? 'promoted' : 'rejected',
      validationNotes: promote
        ? `Candidate passed holdout retention check (replay loss ${beforeReplayLoss.toFixed(4)} → ${afterReplayLoss.toFixed(4)}) and calibrated threshold updated to ${afterThreshold.toFixed(4)}.`
        : `Candidate rejected to protect historical retention (replay loss ${beforeReplayLoss.toFixed(4)} → ${afterReplayLoss.toFixed(4)} exceeded ${maxRetentionDegradation}x guard).`,
      createdAt: new Date().toISOString(),
    };

    this.state.adaptations.unshift(record);
    this.logAudit(
      actor,
      promote ? 'MODEL_ADAPTED_PROMOTED' : 'MODEL_ADAPTED_REJECTED',
      'adaptation',
      record.id,
      record.validationNotes,
    );
    this.broadcast('adaptation:completed', record);
    this.scheduleSave();
    return record;
  }

  runEvaluationExperiment(
    scenario: DriftScenario,
    useActiveDataset: boolean,
    actor: { uid: string; email: string; role: UserRole },
  ): EvaluationRun {
    let records: PreprocessedRecord[];
    let featureNames: string[];
    let datasetId: string;
    let datasetName: string;
    let sourceType: 'uploaded' | 'synthetic';
    let isControlledDrift: boolean;

    const activeDs = this.state.datasets.find((d) => d.id === this.state.activeDatasetId);

    if (useActiveDataset && activeDs && this.state.prepConfig && activeDs.labeledCount > 20) {
      records = this.state.records;
      featureNames = this.state.prepConfig.featureNames;
      datasetId = activeDs.id;
      datasetName = activeDs.name;
      sourceType = activeDs.sourceType;
      isControlledDrift = activeDs.isControlledDrift;
    } else {
      // Explicitly controlled synthetic benchmark for the requested scenario
      const { csvText } = generateSyntheticDataset(scenario, 1000, 101 + scenario.length * 13);
      const inspection = inspectCsv(csvText);
      const parsed = parseCsvTransactions(csvText, inspection.suggestedMapping);
      datasetId = `BENCH-${scenario}-${Date.now()}`;
      const fitted = fitAndTransformDataset(
        datasetId,
        parsed.transactions,
        parsed.missingValues,
        parsed.duplicateCount,
        parsed.invalidRowCount,
      );
      records = fitted.records;
      featureNames = fitted.config.featureNames;
      datasetName = `Synthetic Benchmark (${scenario.replace(/_/g, ' ')})`;
      sourceType = 'synthetic';
      isControlledDrift = scenario !== 'stable';
    }

    const testLabeled = records.filter((r) => r.split === 'test' && r.rawSummary.label !== undefined);
    const positiveLabels = testLabeled.filter((r) => r.rawSummary.label === 1).length;
    const metrics = runFullBenchmark(records, featureNames, 0.25);

    const run: EvaluationRun = {
      id: `EVL-${Date.now()}`,
      experimentName: `${sourceType === 'synthetic' ? 'Controlled' : 'Uploaded'} Eval — ${scenario.replace(/_/g, ' ')}`,
      datasetId,
      datasetName,
      sourceType,
      scenario,
      isControlledDrift,
      labeledSamplesEvaluated: testLabeled.length,
      positiveLabels,
      results: metrics,
      notes:
        sourceType === 'synthetic'
          ? 'Evaluated on deterministic synthetic PaySim-schema controlled-drift data. Fraud labels were excluded from SSL training and used strictly for offline test scoring.'
          : 'Evaluated on uploaded dataset chronological test split. Fraud labels were excluded from SSL training and used strictly for offline evaluation.',
      createdAt: new Date().toISOString(),
    };

    this.state.evaluations.unshift(run);
    this.logAudit(
      actor,
      'EVALUATION_EXECUTED',
      'evaluation',
      run.id,
      `5 algorithms benchmarked under ${scenario} (${testLabeled.length} labelled test rows, source=${sourceType})`,
    );
    this.broadcast('evaluation:completed', run);
    this.scheduleSave();
    return run;
  }

  updateAlert(
    alertId: string,
    status: AlertStatus,
    reviewNotes: string,
    actor: { uid: string; email: string; role: UserRole },
  ): AlertItem {
    const alert = this.state.alerts.find((a) => a.id === alertId);
    if (!alert) throw new Error('Alert not found.');
    alert.status = status;
    alert.reviewNotes = reviewNotes.slice(0, 1000);
    alert.assignedTo = actor.email;
    alert.updatedAt = new Date().toISOString();
    this.logAudit(actor, 'ALERT_REVIEWED', 'alert', alert.id, `Status set to ${status}`);
    this.broadcast('alert:updated', alert);
    this.scheduleSave();
    return alert;
  }

  stripWeights(m: ModelVersion) {
    const { weights: _w, ...rest } = m;
    return rest;
  }

  getDashboardSummary() {
    const preds = this.state.predictions;
    const totalProcessed = preds.length;
    const suspiciousCount = preds.filter((p) => p.flagged).length;
    const normalCount = totalProcessed - suspiciousCount;
    const avgScore =
      totalProcessed > 0
        ? preds.reduce((a, b) => a + b.anomalyScore, 0) / totalProcessed
        : 0;
    const avgLatency =
      totalProcessed > 0
        ? preds.reduce((a, b) => a + b.latencyMs, 0) / totalProcessed
        : 0;
    const openAlerts = this.state.alerts.filter((a) => a.status === 'Open' || a.status === 'Investigating').length;
    const activeModel = this.state.models.find((m) => m.id === this.state.activeModelId);
    const activeDataset = this.state.datasets.find((d) => d.id === this.state.activeDatasetId);
    const testTotal = this.state.records.filter((r) => r.split === 'test').length;

    return {
      totalProcessed,
      normalCount,
      suspiciousCount,
      avgAnomalyScore: Number(avgScore.toFixed(4)),
      avgLatencyMs: Number(avgLatency.toFixed(3)),
      openAlerts,
      totalDriftEvents: this.state.driftEvents.length,
      activeDriftEvents: this.state.driftEvents.filter((d) => d.status === 'Detected').length,
      trustedBufferCount: this.state.bufferSamples.filter((b) => b.tier === 'trusted').length,
      replayBufferCount: this.state.bufferSamples.filter((b) => b.tier === 'replay').length,
      streamCursor: this.state.streamCursor,
      testTotal,
      activeModel: activeModel ? this.stripWeights(activeModel) : null,
      activeDataset: activeDataset ?? null,
      adwinWindowSize: this.adwin.getWindowSize(),
      adwinMeanError: Number(this.adwin.getMean().toFixed(4)),
      riskConfig: this.state.riskConfig,
      driftConfig: this.state.driftConfig,
      recentPredictions: preds.slice(-40).reverse(),
      recentAlerts: this.state.alerts.slice(0, 8),
      recentDrift: this.state.driftEvents.slice(0, 6),
      psiReports: this.state.psiReports,
      trendSeries: preds.slice(-120).map((p) => ({
        tx: p.transactionId,
        step: p.step,
        error: p.reconstructionError,
        score: p.anomalyScore,
        threshold: p.threshold,
        flagged: p.flagged ? 1 : 0,
      })),
    };
  }
}
