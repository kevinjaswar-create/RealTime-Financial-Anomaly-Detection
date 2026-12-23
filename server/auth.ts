import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type { LocalUserRecord, UserRole } from './types.ts';

const ADMIN_EMAIL = 'kevinjaswar@gmail.com';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

// Initialize firebase-admin with projectId ONLY (verifyIdToken requires zero IAM permissions)
function getFirebaseProjectId(): string | null {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return null;
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    if (!raw.projectId || raw.projectId === 'remixed-project-id') return null;
    return String(raw.projectId);
  } catch {
    return null;
  }
}

const firebaseProjectId = getFirebaseProjectId();
if (firebaseProjectId && getApps().length === 0) {
  initializeApp({ projectId: firebaseProjectId });
}

export interface AuthUser {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  source: 'firebase' | 'local';
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
    }
  }
}

export function hashPassword(password: string, existingSalt?: string): { salt: string; hash: string } {
  const salt = existingSalt ?? crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyPassword(password: string, salt: string, storedHash: string): boolean {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(storedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function signSessionToken(user: { uid: string; email: string; displayName: string; role: UserRole }): string {
  const payload = Buffer.from(
    JSON.stringify({
      uid: user.uid,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      exp: Date.now() + 1000 * 60 * 60 * 24, // 24h
    }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `local.${payload}.${sig}`;
}

export function verifyLocalToken(token: string): AuthUser | null {
  if (!token.startsWith('local.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sig] = parts;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));
    if (typeof parsed.exp !== 'number' || parsed.exp < Date.now()) return null;
    return {
      uid: String(parsed.uid),
      email: String(parsed.email),
      displayName: String(parsed.displayName || parsed.email),
      role: (parsed.role as UserRole) || 'analyst',
      source: 'local',
    };
  } catch {
    return null;
  }
}

export async function authenticateBearer(
  token: string,
  lookupLocalUser: (uid: string) => LocalUserRecord | undefined,
  lookupRoleOverride: (uid: string) => UserRole | undefined,
): Promise<AuthUser | null> {
  if (!token) return null;

  // 1. Server-signed local session token (scrypt email/password auth)
  if (token.startsWith('local.')) {
    const decoded = verifyLocalToken(token);
    if (!decoded) return null;
    const record = lookupLocalUser(decoded.uid);
    if (!record || !record.active) return null;
    return {
      uid: record.uid,
      email: record.email,
      displayName: record.displayName,
      role: record.role,
      source: 'local',
    };
  }

  // 2. Firebase ID token (Google Sign-In)
  if (firebaseProjectId) {
    try {
      const decoded = await getAuth().verifyIdToken(token);
      const email = decoded.email ?? '';
      const roleOverride = lookupRoleOverride(decoded.uid);
      const isBootstrapAdmin = decoded.email_verified && email.toLowerCase() === ADMIN_EMAIL.toLowerCase();
      const role: UserRole = roleOverride ?? (isBootstrapAdmin ? 'admin' : 'analyst');
      return {
        uid: decoded.uid,
        email,
        displayName: (decoded.name as string | undefined) || email || 'Analyst',
        role,
        source: 'firebase',
      };
    } catch {
      return null;
    }
  }

  return null;
}

export function createAuthMiddleware(
  lookupLocalUser: (uid: string) => LocalUserRecord | undefined,
  lookupRoleOverride: (uid: string) => UserRole | undefined,
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const token = header.slice(7).trim();
    const user = await authenticateBearer(token, lookupLocalUser, lookupRoleOverride);
    if (!user) {
      res.status(401).json({ error: 'Invalid or expired authentication token.' });
      return;
    }
    req.authUser = user;
    next();
  };
}

export function requireRoles(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      res.status(403).json({
        error: `Insufficient permissions. Required role: ${roles.join(' or ')}.`,
      });
      return;
    }
    next();
  };
}
