import crypto from 'node:crypto';
import type { Db } from './db.js';

const SCRYPT_KEYLEN = 64;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

/** Name of the session cookie (httpOnly, single-admin auth). */
export const SESSION_COOKIE = 'cinema_session';

export interface Auth {
  verify(password: string): boolean;
  createSession(): { token: string; expiresAt: number };
  isValidSession(token: string): boolean;
  deleteSession(token: string): void;
}

/**
 * Single-admin authentication. The configured ADMIN_PASSWORD is hashed with
 * scrypt using a per-process random salt (login verification only lives for
 * the process; sessions are DB-backed tokens and survive restarts).
 */
export function createAuth(db: Db, adminPassword: string): Auth {
  const salt = crypto.randomBytes(16);
  const expected = crypto.scryptSync(adminPassword, salt, SCRYPT_KEYLEN);

  return {
    verify(password: string): boolean {
      const actual = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
      return crypto.timingSafeEqual(actual, expected);
    },

    createSession() {
      const token = crypto.randomBytes(32).toString('hex');
      const createdAt = Date.now();
      const expiresAt = createdAt + SESSION_TTL_MS;
      db.prepare(
        'INSERT INTO sessions (token, created_at, expires_at) VALUES (?, ?, ?)',
      ).run(token, createdAt, expiresAt);
      return { token, expiresAt };
    },

    isValidSession(token: string): boolean {
      const row = db
        .prepare('SELECT expires_at FROM sessions WHERE token = ?')
        .get(token) as { expires_at: number } | undefined;
      if (!row) return false;
      if (row.expires_at < Date.now()) {
        db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
        return false;
      }
      return true;
    },

    deleteSession(token: string): void {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    },
  };
}
