/**
 * The shared secret between the backend and the subtitle worker (contract
 * L22). The worker never opens the database; it authenticates with this
 * token.
 *
 * `WORKER_TOKEN` from the environment wins. When it is empty the token is
 * generated once and kept in `DATA_DIR/worker.token` (mode 600) so a restart
 * does not lock the running worker out. The token is never logged and never
 * leaves the process through a response.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const WORKER_TOKEN_FILENAME = 'worker.token';

export function workerTokenPath(dataDir: string): string {
  return path.join(dataDir, WORKER_TOKEN_FILENAME);
}

/**
 * Configured token, else the stored one, else a freshly generated one that is
 * written to disk. Calling it again returns the same value.
 */
export function resolveWorkerToken(
  configured: string | undefined,
  dataDir: string,
): string {
  const fromEnv = configured?.trim() ?? '';
  if (fromEnv) return fromEnv;

  const file = workerTokenPath(dataDir);
  try {
    const stored = fs.readFileSync(file, 'utf8').trim();
    if (stored) return stored;
  } catch {
    // No file yet (or unreadable): it is created below.
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
  try {
    // writeFileSync's mode is filtered by the umask; an existing file keeps
    // its own mode. Neither matters on Windows, where modes are advisory.
    fs.chmodSync(file, 0o600);
  } catch {
    // A filesystem without POSIX modes still authorizes by content.
  }
  return token;
}
