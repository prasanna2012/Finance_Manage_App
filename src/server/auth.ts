import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { getDb } from './db.ts';

const SESSION_SECRET = process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
  ? process.env.SESSION_SECRET
  : crypto.randomBytes(32).toString('hex');

const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

export interface SessionPayload {
  username: string;
  exp: number;
}

export interface AuthedRequest extends Request {
  adminUser?: SessionPayload;
}

function getEnvPasscode(): string | null {
  const val = process.env.ADMIN_PASSCODE?.trim();
  return val && val.length > 0 ? val : null;
}

export function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const finalSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, finalSalt, 64).toString('hex');
  return { hash: derived, salt: finalSalt };
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const stored = Buffer.from(hash, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

export function constantTimeStringEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createSessionToken(username: string): string {
  const payload: SessionPayload = {
    username,
    exp: Date.now() + SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  if (!constantTimeStringEquals(providedSig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed || typeof parsed.username !== 'string' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getAdminSetupState(): {
  needsSetup: boolean;
  envPasscodeConfigured: boolean;
  hasStoredAdmin: boolean;
  storedUsername: string | null;
} {
  const envPasscodeConfigured = getEnvPasscode() !== null;
  const db = getDb();
  const row = db.prepare('SELECT username FROM admin_users ORDER BY id ASC LIMIT 1').get() as
    | { username: string }
    | undefined;
  const hasStoredAdmin = Boolean(row);
  return {
    needsSetup: !envPasscodeConfigured && !hasStoredAdmin,
    envPasscodeConfigured,
    hasStoredAdmin,
    storedUsername: row?.username ?? null,
  };
}

export function claimFirstAdmin(username: string, password: string): { username: string } {
  const state = getAdminSetupState();
  if (!state.needsSetup) {
    throw new Error('Admin account is already configured.');
  }
  const cleanUser = username.trim().toLowerCase();
  if (cleanUser.length < 3 || cleanUser.length > 40) {
    throw new Error('Username must be between 3 and 40 characters.');
  }
  if (password.length < 6) {
    throw new Error('Password must be at least 6 characters long.');
  }

  const { hash, salt } = hashPassword(password);
  const now = new Date().toISOString();
  const db = getDb();
  db.prepare(
    `INSERT INTO admin_users (username, password_hash, password_salt, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(cleanUser, hash, salt, now, now);

  return { username: cleanUser };
}

export function authenticateAdmin(usernameInput: string, passwordInput: string): { username: string } | null {
  const envPasscode = getEnvPasscode();
  const cleanUser = (usernameInput || 'admin').trim().toLowerCase();

  // Configured ADMIN_PASSCODE environment secret always takes precedence
  if (envPasscode !== null) {
    if (constantTimeStringEquals(passwordInput, envPasscode)) {
      return { username: cleanUser || 'admin' };
    }
    return null;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT username, password_hash, password_salt FROM admin_users WHERE username = ?')
    .get(cleanUser) as { username: string; password_hash: string; password_salt: string } | undefined;

  if (!row) {
    // Also check if single admin exists and user left username blank
    if (!usernameInput.trim()) {
      const firstAdmin = db
        .prepare('SELECT username, password_hash, password_salt FROM admin_users ORDER BY id ASC LIMIT 1')
        .get() as { username: string; password_hash: string; password_salt: string } | undefined;
      if (firstAdmin && verifyPassword(passwordInput, firstAdmin.password_hash, firstAdmin.password_salt)) {
        return { username: firstAdmin.username };
      }
    }
    return null;
  }

  if (!verifyPassword(passwordInput, row.password_hash, row.password_salt)) {
    return null;
  }

  return { username: row.username };
}

export function updateAdminPassword(username: string, currentPassword: string, newPassword: string): void {
  if (getEnvPasscode() !== null) {
    throw new Error('Password is managed by the ADMIN_PASSCODE environment secret.');
  }
  if (newPassword.length < 6) {
    throw new Error('New password must be at least 6 characters long.');
  }
  const db = getDb();
  const row = db
    .prepare('SELECT id, password_hash, password_salt FROM admin_users WHERE username = ?')
    .get(username) as { id: number; password_hash: string; password_salt: string } | undefined;

  if (!row || !verifyPassword(currentPassword, row.password_hash, row.password_salt)) {
    throw new Error('Current password is incorrect.');
  }

  const { hash, salt } = hashPassword(newPassword);
  db.prepare('UPDATE admin_users SET password_hash = ?, password_salt = ?, updated_at = ? WHERE id = ?').run(
    hash,
    salt,
    new Date().toISOString(),
    row.id,
  );
}

export function requireAdminAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  const session = verifySessionToken(token);
  if (!session) {
    res.status(401).json({ error: 'Invalid or expired session' });
    return;
  }

  req.adminUser = session;
  next();
}
