import crypto from 'crypto';
import http from 'http';
import path from 'path';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import {
  authenticateBearer,
  createAuthMiddleware,
  hashPassword,
  requireRoles,
  signSessionToken,
  verifyPassword,
} from './server/auth.ts';
import { inspectCsv } from './server/ml/preprocessor.ts';
import { PYTHON_REFERENCE_SCRIPTS } from './server/ml/pythonExport.ts';
import { SentinelStore } from './server/store.ts';
import type { AlertStatus, DriftScenario, LocalUserRecord, UserRole } from './server/types.ts';

const PORT = 3000;
const ADMIN_EMAIL = 'kevinjaswar@gmail.com';
const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const store = new SentinelStore();

app.use(express.json({ limit: '12mb' }));

// Broadcast helper pushing named idempotent events to authenticated WS clients
const clients = new Set<WebSocket>();
store.setBroadcast((event, payload) => {
  const message = JSON.stringify({ event, payload, ts: Date.now() });
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(message);
    }
  }
});

let liveStreamTimer: NodeJS.Timeout | null = null;
let liveStreamRunning = false;

function stopLiveStream() {
  if (liveStreamTimer) {
    clearInterval(liveStreamTimer);
    liveStreamTimer = null;
  }
  liveStreamRunning = false;
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ event: 'stream:status', payload: { running: false }, ts: Date.now() }));
    }
  }
}

wss.on('connection', async (ws, req) => {
  // Parse optional token from query parameter for WS authentication
  const reqUrl = new URL(req.url || '/ws', `http://localhost:${PORT}`);
  const token = reqUrl.searchParams.get('token') ?? '';
  const user = await authenticateBearer(
    token,
    (uid) => store.state.localUsers.find((u) => u.uid === uid),
    (uid) => store.state.roleOverrides[uid],
  );
  if (!user) {
    ws.close(4001, 'Unauthorized');
    return;
  }

  clients.add(ws);
  ws.send(
    JSON.stringify({
      event: 'connected',
      payload: { user: { uid: user.uid, email: user.email, role: user.role }, streamRunning: liveStreamRunning },
      ts: Date.now(),
    }),
  );

  ws.on('close', () => {
    clients.delete(ws);
  });
});

// Public health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'SentinelSSL' });
});

// --- Module 1: Local Server-Verified Email/Password Auth ---
app.post('/api/auth/register', (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  const displayName = String(req.body?.displayName ?? '').trim();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Enter a valid email address.' });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    return;
  }
  if (!displayName || displayName.length > 100) {
    res.status(400).json({ error: 'Enter a display name (up to 100 characters).' });
    return;
  }
  if (store.state.localUsers.some((u) => u.email === email)) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const isFirst = store.state.localUsers.length === 0;
  const role: UserRole =
    email === ADMIN_EMAIL.toLowerCase() || isFirst ? 'admin' : 'analyst';
  const { salt, hash } = hashPassword(password);
  const now = new Date().toISOString();

  const user: LocalUserRecord = {
    uid: `USR-${crypto.randomBytes(8).toString('hex')}`,
    email,
    displayName,
    role,
    active: true,
    passwordSalt: salt,
    passwordHash: hash,
    createdAt: now,
    updatedAt: now,
  };

  store.state.localUsers.push(user);
  store.logAudit(
    { uid: user.uid, email: user.email, role: user.role },
    'USER_REGISTERED',
    'user',
    user.uid,
    `Registered local account with role=${user.role}`,
  );
  store.scheduleSave();

  const token = signSessionToken(user);
  res.status(201).json({
    token,
    user: {
      uid: user.uid,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      active: user.active,
      createdAt: user.createdAt,
    },
  });
});

app.post('/api/auth/login', (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  const found = store.state.localUsers.find((u) => u.email === email);

  if (!found || !found.active || !verifyPassword(password, found.passwordSalt, found.passwordHash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  store.logAudit(
    { uid: found.uid, email: found.email, role: found.role },
    'USER_LOGGED_IN',
    'user',
    found.uid,
    'Signed in via scrypt-verified password authentication',
  );

  const token = signSessionToken(found);
  res.json({
    token,
    user: {
      uid: found.uid,
      email: found.email,
      displayName: found.displayName,
      role: found.role,
      active: found.active,
      createdAt: found.createdAt,
    },
  });
});

// Require auth for all remaining API endpoints
const authGuard = createAuthMiddleware(
  (uid) => store.state.localUsers.find((u) => u.uid === uid),
  (uid) => store.state.roleOverrides[uid],
);
app.use('/api', authGuard);

app.get('/api/auth/me', (req, res) => {
  res.json({ user: req.authUser });
});

app.patch('/api/profile', (req, res) => {
  const displayName = String(req.body?.displayName ?? '').trim();
  if (!displayName || displayName.length > 100) {
    res.status(400).json({ error: 'Display name must be between 1 and 100 characters.' });
    return;
  }
  const actor = req.authUser!;
  if (actor.source === 'local') {
    const rec = store.state.localUsers.find((u) => u.uid === actor.uid);
    if (rec) {
      rec.displayName = displayName;
      rec.updatedAt = new Date().toISOString();
      store.scheduleSave();
    }
  }
  store.logAudit(actor, 'PROFILE_UPDATED', 'user', actor.uid, `Display name updated to ${displayName}`);
  res.json({ user: { ...actor, displayName } });
});

// --- Admin / User Management ---
app.get('/api/admin/users', requireRoles('admin'), (_req, res) => {
  const users = store.state.localUsers.map(({ passwordHash: _ph, passwordSalt: _ps, ...rest }) => rest);
  res.json({ users, roleOverrides: store.state.roleOverrides });
});

app.patch('/api/admin/users/:uid', requireRoles('admin'), (req, res) => {
  const { uid } = req.params;
  const role = req.body?.role as UserRole | undefined;
  const active = req.body?.active as boolean | undefined;

  if (role && !['admin', 'analyst', 'viewer'].includes(role)) {
    res.status(400).json({ error: 'Invalid role.' });
    return;
  }
  if (uid === req.authUser!.uid && (active === false || (role && role !== 'admin'))) {
    res.status(400).json({ error: 'Administrators cannot disable or demote their own active account.' });
    return;
  }

  const local = store.state.localUsers.find((u) => u.uid === uid);
  if (local) {
    if (role) local.role = role;
    if (typeof active === 'boolean') local.active = active;
    local.updatedAt = new Date().toISOString();
  }
  if (role) {
    store.state.roleOverrides[uid] = role;
  }

  store.logAudit(
    req.authUser!,
    'USER_ROLE_UPDATED',
    'user',
    uid,
    `Updated user permissions (role=${role ?? 'unchanged'}, active=${active ?? 'unchanged'})`,
  );
  store.scheduleSave();
  res.json({ ok: true });
});

app.get('/api/audit-logs', requireRoles('admin', 'analyst'), (req, res) => {
  const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 80));
  res.json({ logs: [...store.state.auditLogs].reverse().slice(0, limit) });
});

// --- Dashboard ---
app.get('/api/dashboard', (_req, res) => {
  res.json({ ...store.getDashboardSummary(), streamRunning: liveStreamRunning });
});

// --- Modules 2 & 3: Datasets & Preprocessing ---
app.post('/api/datasets/inspect', requireRoles('admin', 'analyst'), (req, res) => {
  try {
    const csvText = String(req.body?.csvText ?? '');
    if (!csvText) {
      res.status(400).json({ error: 'CSV content is empty.' });
      return;
    }
    res.json(inspectCsv(csvText));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to inspect CSV.' });
  }
});

app.post('/api/datasets/upload', requireRoles('admin', 'analyst'), (req, res) => {
  try {
    const name = String(req.body?.name ?? 'Uploaded Transaction Dataset').trim();
    const csvText = String(req.body?.csvText ?? '');
    const mapping = req.body?.mapping;
    if (!csvText || csvText.length < 10) {
      res.status(400).json({ error: 'Please provide valid CSV file content.' });
      return;
    }
    stopLiveStream();
    const out = store.ingestCsv(name, csvText, mapping, req.authUser!, 'uploaded');
    res.status(201).json(out);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Dataset upload failed.' });
  }
});

app.post('/api/datasets/synthetic', requireRoles('admin', 'analyst'), (req, res) => {
  try {
    const validScenarios: DriftScenario[] = [
      'stable',
      'abrupt',
      'gradual',
      'recurring',
      'anomalies_during_drift',
    ];
    const scenario = req.body?.scenario as DriftScenario;
    if (!validScenarios.includes(scenario)) {
      res.status(400).json({ error: 'Unsupported scenario.' });
      return;
    }
    const rows = Number(req.body?.rows) || 1200;
    stopLiveStream();
    const out = store.generateSynthetic(scenario, rows, req.authUser!);
    res.status(201).json(out);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Synthetic generation failed.' });
  }
});

app.get('/api/datasets', (_req, res) => {
  res.json({
    datasets: store.state.datasets,
    activeDatasetId: store.state.activeDatasetId,
    prepConfig: store.state.prepConfig,
  });
});

app.get('/api/transactions', (req, res) => {
  const split = String(req.query.split ?? 'all');
  const search = String(req.query.search ?? '').toLowerCase();
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(10, Number(req.query.pageSize) || 25));

  let items = store.state.records;
  if (split !== 'all') {
    items = items.filter((r) => r.split === split);
  }
  if (search) {
    items = items.filter(
      (r) =>
        r.id.toLowerCase().includes(search) ||
        r.rawSummary.type.toLowerCase().includes(search),
    );
  }

  const total = items.length;
  const start = (page - 1) * pageSize;
  const slice = items.slice(start, start + pageSize);
  const predMap = new Map(store.state.predictions.map((p) => [p.transactionId, p]));

  res.json({
    total,
    page,
    pageSize,
    featureNames: store.state.prepConfig?.featureNames ?? [],
    items: slice.map((r) => ({
      id: r.id,
      step: r.step,
      split: r.split,
      ...r.rawSummary,
      prediction: predMap.get(r.id) ?? null,
    })),
  });
});

// --- Module 4: Self-Supervised Learning Model ---
app.get('/api/models', (_req, res) => {
  res.json({
    activeModelId: store.state.activeModelId,
    models: store.state.models.map((m) => store.stripWeights(m)),
  });
});

app.post('/api/models/train', requireRoles('admin', 'analyst'), (req, res) => {
  try {
    const model = store.trainModel(req.body ?? {}, req.authUser!);
    res.status(201).json({ model: store.stripWeights(model) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Model training failed.' });
  }
});

app.post('/api/models/:id/activate', requireRoles('admin', 'analyst'), (req, res) => {
  try {
    const m = store.activateModel(req.params.id, req.authUser!);
    res.json({ model: store.stripWeights(m) });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Activation failed.' });
  }
});

app.get('/api/models/:id/export', requireRoles('admin', 'analyst'), (req, res) => {
  const m = store.state.models.find((x) => x.id === req.params.id);
  if (!m) {
    res.status(404).json({ error: 'Model version not found.' });
    return;
  }
  res.setHeader('Content-Disposition', `attachment; filename="${m.version}_checkpoint.json"`);
  res.json(m);
});

// --- Module 5: Real-Time Anomaly Detection & Live Stream ---
app.post('/api/predict/single', requireRoles('admin', 'analyst'), (req, res) => {
  try {
    const body = req.body ?? {};
    const amount = Number(body.amount);
    const step = Number(body.step ?? 1);
    if (!Number.isFinite(amount) || amount < 0) {
      res.status(400).json({ error: 'Amount must be a non-negative number.' });
      return;
    }
    const oldbalanceOrg = body.oldbalanceOrg === undefined ? amount * 2 : Number(body.oldbalanceOrg);
    const newbalanceOrig = body.newbalanceOrig === undefined ? amount : Number(body.newbalanceOrig);
    const oldbalanceDest = body.oldbalanceDest === undefined ? 0 : Number(body.oldbalanceDest);
    const newbalanceDest = body.newbalanceDest === undefined ? amount : Number(body.newbalanceDest);
    if (
      ![oldbalanceOrg, newbalanceOrig, oldbalanceDest, newbalanceDest].every(
        (v) => Number.isFinite(v) && v >= 0,
      )
    ) {
      res.status(400).json({ error: 'All balance fields must be finite non-negative numbers.' });
      return;
    }
    const pred = store.scoreCustomTransaction({
      id: body.id ? String(body.id).slice(0, 64) : `LIVE-${Date.now().toString().slice(-6)}`,
      step: Number.isFinite(step) && step >= 0 ? step : 1,
      amount,
      type: String(body.type ?? 'TRANSFER').toUpperCase(),
      oldbalanceOrg,
      newbalanceOrig,
      oldbalanceDest,
      newbalanceDest,
    });
    res.json({ prediction: pred });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Prediction failed.' });
  }
});

app.post('/api/predict/batch', requireRoles('admin', 'analyst'), (req, res) => {
  try {
    const count = Number(req.body?.count) || 80;
    const result = store.scoreTestBatch(count);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Batch scoring failed.' });
  }
});

app.post('/api/stream/start', requireRoles('admin', 'analyst'), (req, res) => {
  if (!store.state.activeModelId) {
    res.status(400).json({ error: 'Train a model before starting the live stream.' });
    return;
  }
  const intervalMs = Math.max(250, Math.min(2000, Number(req.body?.intervalMs) || 600));
  const batchPerTick = Math.max(1, Math.min(10, Number(req.body?.batchPerTick) || 4));
  stopLiveStream();
  liveStreamRunning = true;

  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ event: 'stream:status', payload: { running: true }, ts: Date.now() }));
    }
  }

  liveStreamTimer = setInterval(() => {
    try {
      const out = store.scoreTestBatch(batchPerTick);
      if (out.remaining === 0) {
        stopLiveStream();
      }
    } catch {
      stopLiveStream();
    }
  }, intervalMs);

  res.json({ running: true, intervalMs, batchPerTick });
});

app.post('/api/stream/stop', requireRoles('admin', 'analyst'), (_req, res) => {
  stopLiveStream();
  res.json({ running: false });
});

app.post('/api/stream/reset', requireRoles('admin', 'analyst'), (_req, res) => {
  stopLiveStream();
  store.resetStream();
  res.json({ reset: true });
});

// --- Module 6: Concept Drift Monitoring ---
app.get('/api/drift', (_req, res) => {
  res.json({
    events: store.state.driftEvents,
    psiReports: store.state.psiReports,
    config: store.state.driftConfig,
    predictionsWindow: store.state.predictions.slice(-150).map((p) => ({
      tx: p.transactionId,
      step: p.step,
      error: p.reconstructionError,
      threshold: p.threshold,
      flagged: p.flagged,
    })),
  });
});

app.patch('/api/drift/config', requireRoles('admin', 'analyst'), (req, res) => {
  const nextDelta =
    req.body?.adwinDelta === undefined ? store.state.driftConfig.adwinDelta : Number(req.body.adwinDelta);
  const nextMinWin =
    req.body?.adwinMinWindow === undefined
      ? store.state.driftConfig.adwinMinWindow
      : Math.floor(Number(req.body.adwinMinWindow));
  const nextPsiMod =
    req.body?.psiModerate === undefined ? store.state.driftConfig.psiModerate : Number(req.body.psiModerate);
  const nextPsiHigh =
    req.body?.psiHigh === undefined ? store.state.driftConfig.psiHigh : Number(req.body.psiHigh);

  if (!Number.isFinite(nextDelta) || nextDelta < 0.0001 || nextDelta > 0.1) {
    res.status(400).json({ error: 'ADWIN delta must be between 0.0001 and 0.1.' });
    return;
  }
  if (!Number.isFinite(nextMinWin) || nextMinWin < 10 || nextMinWin > 100) {
    res.status(400).json({ error: 'ADWIN minimum window must be between 10 and 100.' });
    return;
  }
  if (!Number.isFinite(nextPsiMod) || nextPsiMod < 0.02 || nextPsiMod > 0.5) {
    res.status(400).json({ error: 'Moderate PSI threshold must be between 0.02 and 0.5.' });
    return;
  }
  if (!Number.isFinite(nextPsiHigh) || nextPsiHigh < nextPsiMod || nextPsiHigh > 1.0) {
    res.status(400).json({ error: 'High PSI threshold must be between moderate PSI and 1.0.' });
    return;
  }

  store.state.driftConfig = {
    adwinDelta: nextDelta,
    adwinMinWindow: nextMinWin,
    psiModerate: nextPsiMod,
    psiHigh: nextPsiHigh,
  };
  store.applyDriftConfig();

  store.logAudit(req.authUser!, 'DRIFT_CONFIG_UPDATED', 'config', 'drift', JSON.stringify(store.state.driftConfig));
  res.json({ config: store.state.driftConfig });
});

app.patch('/api/drift/:id', requireRoles('admin', 'analyst'), (req, res) => {
  const found = store.state.driftEvents.find((e) => e.id === req.params.id);
  if (!found) {
    res.status(404).json({ error: 'Drift event not found.' });
    return;
  }
  const status = req.body?.status;
  if (!['Detected', 'Adapted', 'Dismissed'].includes(status)) {
    res.status(400).json({ error: 'Invalid drift status.' });
    return;
  }
  found.status = status;
  store.scheduleSave();
  res.json({ event: found });
});

// --- Module 7: Adaptive Learning ---
app.get('/api/adaptive', (_req, res) => {
  const trusted = store.state.bufferSamples.filter((b) => b.tier === 'trusted');
  const replay = store.state.bufferSamples.filter((b) => b.tier === 'replay');
  res.json({
    trustedCount: trusted.length,
    replayCount: replay.length,
    confirmedCount: store.state.bufferSamples.filter((b) => b.confirmedByAnalyst).length,
    recentBufferSamples: [...store.state.bufferSamples].reverse().slice(0, 40).map(({ vector: _v, ...rest }) => rest),
    adaptations: store.state.adaptations,
    driftEventsOpen: store.state.driftEvents.filter((d) => d.status === 'Detected'),
  });
});

app.post('/api/adaptive/run', requireRoles('admin', 'analyst'), (req, res) => {
  try {
    const triggerDriftId = req.body?.triggerDriftId ? String(req.body.triggerDriftId) : undefined;
    const maxDegradation = Math.max(1.05, Math.min(2.5, Number(req.body?.maxRetentionDegradation) || 1.45));
    const result = store.runAdaptiveUpdate(req.authUser!, triggerDriftId, maxDegradation);
    res.status(201).json({ adaptation: result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Adaptation failed.' });
  }
});

app.patch('/api/adaptive/buffer/:id/confirm', requireRoles('admin', 'analyst'), (req, res) => {
  const sample = store.state.bufferSamples.find((b) => b.id === req.params.id);
  if (!sample) {
    res.status(404).json({ error: 'Buffer sample not found.' });
    return;
  }
  sample.confirmedByAnalyst = Boolean(req.body?.confirmed ?? true);
  store.logAudit(req.authUser!, 'BUFFER_SAMPLE_LOCKED', 'buffer', sample.id, `confirmed=${sample.confirmedByAnalyst}`);
  store.scheduleSave();
  res.json({ sample: { ...sample, vector: undefined } });
});

// --- Module 8: Alerts & Risk Config ---
app.get('/api/alerts', (req, res) => {
  const risk = String(req.query.risk ?? 'all');
  const status = String(req.query.status ?? 'all');
  let items = store.state.alerts;
  if (risk !== 'all') items = items.filter((a) => a.riskLevel === risk);
  if (status !== 'all') items = items.filter((a) => a.status === status);
  res.json({ alerts: items, riskConfig: store.state.riskConfig });
});

app.patch('/api/alerts/:id', requireRoles('admin', 'analyst'), (req, res) => {
  try {
    const status = String(req.body?.status ?? '') as AlertStatus;
    if (!['Open', 'Investigating', 'Confirmed Fraud', 'False Positive', 'Dismissed'].includes(status)) {
      res.status(400).json({ error: 'Invalid alert status.' });
      return;
    }
    const notes = String(req.body?.reviewNotes ?? '');
    const alert = store.updateAlert(req.params.id, status, notes, req.authUser!);
    res.json({ alert });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Alert update failed.' });
  }
});

app.patch('/api/config/risk', requireRoles('admin', 'analyst'), (req, res) => {
  const nextMed =
    req.body?.mediumMultiplier === undefined
      ? store.state.riskConfig.mediumMultiplier
      : Number(req.body.mediumMultiplier);
  const nextHigh =
    req.body?.highMultiplier === undefined
      ? store.state.riskConfig.highMultiplier
      : Number(req.body.highMultiplier);
  const nextCrit =
    req.body?.criticalMultiplier === undefined
      ? store.state.riskConfig.criticalMultiplier
      : Number(req.body.criticalMultiplier);

  if (!Number.isFinite(nextMed) || nextMed <= 0.1 || nextMed >= 5) {
    res.status(400).json({ error: 'Medium multiplier must be between 0.1 and 5.' });
    return;
  }
  if (!Number.isFinite(nextHigh) || nextHigh < nextMed || nextHigh >= 8) {
    res.status(400).json({ error: 'High multiplier must be >= medium multiplier and < 8.' });
    return;
  }
  if (!Number.isFinite(nextCrit) || nextCrit < nextHigh || nextCrit >= 12) {
    res.status(400).json({ error: 'Critical multiplier must be >= high multiplier and < 12.' });
    return;
  }

  store.state.riskConfig = {
    mediumMultiplier: nextMed,
    highMultiplier: nextHigh,
    criticalMultiplier: nextCrit,
  };
  store.logAudit(req.authUser!, 'RISK_CONFIG_UPDATED', 'config', 'risk', JSON.stringify(store.state.riskConfig));
  store.scheduleSave();
  res.json({ riskConfig: store.state.riskConfig });
});

// --- Module 10: Evaluations & Research Reports ---
app.get('/api/evaluations', (_req, res) => {
  res.json({ evaluations: store.state.evaluations });
});

app.post('/api/evaluations/run', requireRoles('admin', 'analyst'), (req, res) => {
  try {
    const validScenarios: DriftScenario[] = [
      'stable',
      'abrupt',
      'gradual',
      'recurring',
      'anomalies_during_drift',
    ];
    const scenario = (req.body?.scenario ?? 'abrupt') as DriftScenario;
    if (!validScenarios.includes(scenario)) {
      res.status(400).json({ error: 'Invalid scenario.' });
      return;
    }
    const useActive = Boolean(req.body?.useActiveDataset);
    const run = store.runEvaluationExperiment(scenario, useActive, req.authUser!);
    res.status(201).json({ evaluation: run });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Evaluation failed.' });
  }
});

app.get('/api/reports/python', (_req, res) => {
  res.json({ scripts: PYTHON_REFERENCE_SCRIPTS });
});

app.get('/api/reports/export', (req, res) => {
  const format = String(req.query.format ?? 'markdown');
  const latestEval = store.state.evaluations[0];
  const summary = store.getDashboardSummary();

  if (format === 'json') {
    res.json({
      generatedAt: new Date().toISOString(),
      framework: 'SentinelSSL',
      dashboard: {
        totalProcessed: summary.totalProcessed,
        normalCount: summary.normalCount,
        suspiciousCount: summary.suspiciousCount,
        activeModel: summary.activeModel?.version ?? null,
        totalDriftEvents: summary.totalDriftEvents,
      },
      latestEvaluation: latestEval ?? null,
      adaptations: store.state.adaptations.slice(0, 20),
    });
    return;
  }

  const lines = [
    '# SentinelSSL Research Evaluation Report',
    `Generated: ${new Date().toISOString()}`,
    '',
    '## Active System Summary',
    `- Transactions Scored: ${summary.totalProcessed}`,
    `- Normal / Suspicious: ${summary.normalCount} / ${summary.suspiciousCount}`,
    `- Active Model: ${summary.activeModel ? `${summary.activeModel.version} (${summary.activeModel.algorithm}, threshold=${summary.activeModel.threshold})` : 'None trained'}`,
    `- Drift Events Recorded: ${summary.totalDriftEvents}`,
    `- Trusted / Replay Buffer: ${summary.trustedBufferCount} / ${summary.replayBufferCount}`,
    '',
    '## Methodological Caveat',
    'Reconstruction error is NOT a fraud probability. It measures deviation from learned normal feature correlations. Fraud labels are strictly excluded from self-supervised training and used only for offline evaluation.',
    '',
  ];

  if (latestEval) {
    lines.push(`## Latest Benchmark: ${latestEval.experimentName}`);
    lines.push(`Source: ${latestEval.sourceType} | Controlled Drift: ${latestEval.isControlledDrift} | Test Rows: ${latestEval.labeledSamplesEvaluated} (Positives: ${latestEval.positiveLabels})`);
    lines.push('');
    lines.push('| Algorithm | Precision | Recall | F1 | PR-AUC | FPR | Pre-Drift F1 | Post-Drift F1 | Latency (ms) |');
    lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const m of latestEval.results) {
      lines.push(
        `| ${m.modelName} | ${m.precision.toFixed(4)} | ${m.recall.toFixed(4)} | ${m.f1.toFixed(4)} | ${m.prAuc.toFixed(4)} | ${m.fpr.toFixed(4)} | ${m.preDriftF1.toFixed(4)} | ${m.postDriftF1.toFixed(4)} | ${m.latencyMs.toFixed(3)} |`,
      );
    }
  } else {
    lines.push('## Latest Benchmark');
    lines.push('No evaluation run has been executed yet. Run an experiment on the Model Evaluation page to populate verified metrics.');
  }

  res.type('text/markdown').send(lines.join('\n'));
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Vite integration in dev vs static dist in production
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SentinelSSL server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SentinelSSL server:', err);
  process.exit(1);
});
