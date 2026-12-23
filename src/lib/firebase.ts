import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { AlertItem, AdaptationRecord, DatasetInfo, DriftEvent, EvaluationRun, ModelSummary, UserRole } from './types.ts';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export const BOOTSTRAP_ADMIN_EMAIL = 'kevinjaswar@gmail.com';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 120) || 'item';
}

export async function ensureFirebaseUserProfile(uid: string, email: string, displayName: string): Promise<{ role: UserRole; active: boolean; displayName: string }> {
  const cleanUid = sanitizeId(uid);
  const isBootstrap = email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();

  try {
    if (isBootstrap) {
      const adminRef = doc(db, 'admins', cleanUid);
      const adminSnap = await getDoc(adminRef);
      if (!adminSnap.exists()) {
        await setDoc(adminRef, {
          uid: cleanUid,
          email: email.slice(0, 254),
          createdAt: serverTimestamp(),
        });
      }
    }

    const userRef = doc(db, 'users', cleanUid);
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      const role: UserRole = isBootstrap ? 'admin' : 'analyst';
      await setDoc(userRef, {
        uid: cleanUid,
        email: email.slice(0, 254),
        displayName: (displayName || email || 'Analyst').slice(0, 120),
        role,
        active: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { role, active: true, displayName: displayName || email || 'Analyst' };
    }

    const data = snap.data();
    return {
      role: (data.role as UserRole) || (isBootstrap ? 'admin' : 'analyst'),
      active: data.active !== false,
      displayName: String(data.displayName || displayName || email),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${cleanUid}`);
  }
}

export async function updateFirebaseDisplayName(uid: string, displayName: string) {
  const cleanUid = sanitizeId(uid);
  try {
    await updateDoc(doc(db, 'users', cleanUid), {
      displayName: displayName.slice(0, 120),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${cleanUid}`);
  }
}

export async function listFirebaseUsersForAdmin() {
  try {
    const q = query(collection(db, 'users'), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const v = d.data();
      return {
        uid: String(v.uid),
        email: String(v.email),
        displayName: String(v.displayName),
        role: (v.role as UserRole) || 'analyst',
        active: Boolean(v.active),
        source: 'firebase' as const,
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'users');
  }
}

export async function updateFirebaseUserAdminFields(uid: string, role: UserRole, active: boolean) {
  const cleanUid = sanitizeId(uid);
  try {
    await updateDoc(doc(db, 'users', cleanUid), {
      role,
      active,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${cleanUid}`);
  }
}

// Lightweight best-effort metadata mirrors into Firestore when authenticated with Firebase Auth
export async function syncDatasetToFirestore(ds: DatasetInfo) {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;
  const id = sanitizeId(ds.id);
  try {
    await setDoc(doc(db, 'datasets', id), {
      id,
      ownerId: uid,
      name: ds.name.slice(0, 160),
      sourceType: ds.sourceType,
      scenario: (ds.scenario ?? 'custom').slice(0, 64),
      rowCount: ds.validRowCount,
      featureCount: ds.featureNames.length,
      imbalanceRatio: Math.min(1, Math.max(0, ds.imbalanceRatio)),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Firestore dataset mirror skipped:', err);
  }
}

export async function syncModelToFirestore(m: ModelSummary) {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;
  const id = sanitizeId(m.id);
  try {
    await setDoc(doc(db, 'model_versions', id), {
      id,
      ownerId: uid,
      version: m.version.slice(0, 64),
      algorithm: m.algorithm.slice(0, 64),
      trainLoss: Math.max(0, m.trainLoss),
      valLoss: Math.max(0, m.valLoss),
      threshold: Math.max(0, m.threshold),
      status: m.status,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Firestore model mirror skipped:', err);
  }
}

export async function syncAlertToFirestore(a: AlertItem) {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;
  const id = sanitizeId(a.id);
  try {
    await setDoc(doc(db, 'alerts', id), {
      id,
      ownerId: uid,
      txRef: a.transactionId.slice(0, 128),
      anomalyScore: Math.max(0, a.anomalyScore),
      reconstructionError: Math.max(0, a.reconstructionError),
      riskLevel: a.riskLevel,
      status: a.status,
      modelVersion: a.modelVersion.slice(0, 64),
      reviewNotes: (a.reviewNotes ?? '').slice(0, 1000),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Firestore alert mirror skipped:', err);
  }
}

export async function syncDriftToFirestore(e: DriftEvent) {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;
  const id = sanitizeId(e.id);
  try {
    await setDoc(doc(db, 'drift_events', id), {
      id,
      ownerId: uid,
      detector: e.detector,
      target: e.target.slice(0, 120),
      statistic: Math.max(0, e.statistic),
      threshold: Math.max(0, e.threshold),
      severity: e.severity,
      status: e.status,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Firestore drift mirror skipped:', err);
  }
}

export async function syncAdaptationToFirestore(a: AdaptationRecord) {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;
  const id = sanitizeId(a.id);
  try {
    await setDoc(doc(db, 'adaptations', id), {
      id,
      ownerId: uid,
      baseVersion: a.baseVersion.slice(0, 64),
      candidateVersion: a.candidateVersion.slice(0, 64),
      result: a.result,
      beforeThreshold: Math.max(0, a.beforeThreshold),
      afterThreshold: Math.max(0, a.afterThreshold),
      notes: a.validationNotes.slice(0, 1000),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Firestore adaptation mirror skipped:', err);
  }
}

export async function syncEvaluationToFirestore(ev: EvaluationRun) {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;
  const id = sanitizeId(ev.id);
  try {
    await setDoc(doc(db, 'evaluations', id), {
      id,
      ownerId: uid,
      experimentName: ev.experimentName.slice(0, 160),
      scenario: ev.scenario.slice(0, 64),
      isControlledDrift: ev.isControlledDrift,
      summary: ev.notes.slice(0, 1200),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Firestore evaluation mirror skipped:', err);
  }
}
