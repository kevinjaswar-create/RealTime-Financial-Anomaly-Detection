export type UserRole = 'admin' | 'analyst' | 'viewer';

export type DriftScenario =
  | 'stable'
  | 'abrupt'
  | 'gradual'
  | 'recurring'
  | 'anomalies_during_drift';

export type RiskLevel = 'Low' | 'Medium' | 'High' | 'Critical';

export type AlertStatus =
  | 'Open'
  | 'Investigating'
  | 'Confirmed Fraud'
  | 'False Positive'
  | 'Dismissed';

export type SplitType = 'train' | 'val' | 'test';

export interface ColumnMapping {
  timestamp: string;
  amount: string;
  type?: string;
  oldbalanceOrg?: string;
  newbalanceOrig?: string;
  oldbalanceDest?: string;
  newbalanceDest?: string;
  label?: string;
  numericFeatures: string[];
  categoricalFeatures: string[];
}

export interface RawTransaction {
  id: string;
  step: number;
  amount: number;
  type: string;
  oldbalanceOrg: number;
  newbalanceOrig: number;
  oldbalanceDest: number;
  newbalanceDest: number;
  label?: number; // Strictly for offline evaluation; NEVER used in SSL training
  extraNumeric?: Record<string, number>;
  extraCategorical?: Record<string, string>;
  rawLine?: number;
}

export interface PreprocessedRecord {
  id: string;
  step: number;
  split: SplitType;
  vector: number[];
  rawSummary: {
    amount: number;
    type: string;
    oldbalanceOrg: number;
    newbalanceOrig: number;
    oldbalanceDest: number;
    newbalanceDest: number;
    label?: number;
  };
  isDuplicate?: boolean;
}

export interface PreprocessingConfig {
  id: string;
  datasetId: string;
  featureNames: string[];
  numericStats: Record<string, { mean: number; std: number; median: number; min: number; max: number }>;
  categoricalLevels: Record<string, string[]>;
  splitBoundaries: {
    trainEndStep: number;
    valEndStep: number;
    trainCount: number;
    valCount: number;
    testCount: number;
  };
  missingValueCounts: Record<string, number>;
  duplicateCount: number;
  invalidRowCount: number;
  fitOnlyOnTrain: true;
  createdAt: string;
}

export interface DatasetInfo {
  id: string;
  name: string;
  sourceType: 'uploaded' | 'synthetic';
  scenario?: DriftScenario;
  isControlledDrift: boolean;
  rowCount: number;
  validRowCount: number;
  invalidRowCount: number;
  duplicateCount: number;
  labeledCount: number;
  fraudCount: number;
  imbalanceRatio: number;
  featureNames: string[];
  columns: string[];
  mapping: ColumnMapping;
  splitSummary: {
    train: number;
    val: number;
    test: number;
  };
  missingValues: Record<string, number>;
  uploadedBy: string;
  createdAt: string;
}

export interface SerializedLayer {
  rows: number;
  cols: number;
  weights: number[];
  biases: number[];
}

export interface SerializedModel {
  algorithm: 'masked_autoencoder' | 'standard_autoencoder';
  inputDim: number;
  hiddenDim: number;
  latentDim: number;
  maskRatio: number;
  learningRate: number;
  layers: SerializedLayer[];
}

export interface RiskBandConfig {
  mediumMultiplier: number; // default 0.75 * threshold
  highMultiplier: number; // default 1.0 * threshold
  criticalMultiplier: number; // default 1.6 * threshold
}

export interface ModelVersion {
  id: string;
  version: string;
  datasetId: string;
  algorithm: 'masked_autoencoder' | 'standard_autoencoder';
  parentVersionId?: string;
  inputDim: number;
  hiddenDim: number;
  latentDim: number;
  maskRatio: number;
  learningRate: number;
  epochs: number;
  lossHistory: { epoch: number; trainLoss: number; valLoss: number }[];
  trainLoss: number;
  valLoss: number;
  threshold: number;
  calibrationMethod: 'quantile_95' | 'quantile_99' | 'mad_3';
  valErrorStats: { mean: number; std: number; median: number; mad: number; p95: number; p99: number };
  status: 'active' | 'candidate' | 'archived' | 'rejected';
  trainedWithoutLabels: true;
  createdAt: string;
  weights: SerializedModel;
}

export interface PredictionResult {
  id: string;
  transactionId: string;
  step: number;
  modelVersionId: string;
  modelVersion: string;
  reconstructionError: number;
  anomalyScore: number; // Normalized score relative to calibrated threshold (NOT a fraud probability)
  threshold: number;
  riskLevel: RiskLevel;
  flagged: boolean;
  labelForEvalOnly?: number;
  featureErrors: { feature: string; error: number; actual: number; reconstructed: number }[];
  amount: number;
  type: string;
  latencyMs: number;
  analyzedAt: string;
}

export interface DriftEvent {
  id: string;
  detector: 'ADWIN' | 'PSI';
  target: string;
  statistic: number;
  threshold: number;
  severity: 'Moderate' | 'High';
  windowSize: number;
  sampleStep: number;
  description: string;
  status: 'Detected' | 'Adapted' | 'Dismissed';
  handledByAdaptationId?: string;
  detectedAt: string;
}

export interface PsiFeatureReport {
  feature: string;
  psi: number;
  status: 'Stable' | 'Moderate Shift' | 'Significant Shift';
  baselineBins: number[];
  currentBins: number[];
}

export interface BufferSample {
  id: string;
  transactionId: string;
  step: number;
  vector: number[];
  reconstructionError: number;
  anomalyScore: number;
  tier: 'trusted' | 'replay';
  selectionReason: string;
  confirmedByAnalyst: boolean;
  addedAt: string;
}

export interface AdaptationRecord {
  id: string;
  baseVersionId: string;
  baseVersion: string;
  candidateVersionId: string;
  candidateVersion: string;
  triggerDriftId?: string;
  trustedSampleCount: number;
  replaySampleCount: number;
  beforeReplayLoss: number;
  afterReplayLoss: number;
  beforeAdaptLoss: number;
  afterAdaptLoss: number;
  beforeThreshold: number;
  afterThreshold: number;
  result: 'promoted' | 'rejected';
  validationNotes: string;
  createdAt: string;
}

export interface AlertItem {
  id: string;
  transactionId: string;
  predictionId: string;
  step: number;
  amount: number;
  type: string;
  anomalyScore: number;
  reconstructionError: number;
  threshold: number;
  riskLevel: RiskLevel;
  status: AlertStatus;
  modelVersion: string;
  assignedTo?: string;
  reviewNotes: string;
  createdAt: string;
  updatedAt: string;
}

export interface ModelMetrics {
  modelKey:
    | 'isolation_forest'
    | 'standard_autoencoder'
    | 'static_mae'
    | 'mae_with_drift'
    | 'adaptive_framework';
  modelName: string;
  precision: number;
  recall: number;
  f1: number;
  prAuc: number;
  fpr: number;
  latencyMs: number;
  throughputTps: number;
  threshold: number;
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  preDriftF1: number;
  postDriftF1: number;
  preDriftFpr: number;
  postDriftFpr: number;
  driftDetections: number;
  adaptationsCount: number;
}

export interface EvaluationRun {
  id: string;
  experimentName: string;
  datasetId: string;
  datasetName: string;
  sourceType: 'uploaded' | 'synthetic';
  scenario: DriftScenario;
  isControlledDrift: boolean;
  labeledSamplesEvaluated: number;
  positiveLabels: number;
  results: ModelMetrics[];
  notes: string;
  createdAt: string;
}

export interface AuditLogItem {
  id: string;
  actorUid: string;
  actorEmail: string;
  actorRole: UserRole;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
  createdAt: string;
}

export interface LocalUserRecord {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  passwordSalt: string;
  passwordHash: string;
  createdAt: string;
  updatedAt: string;
}
