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
export interface TokenOwner {
  uid: number;
  gid: number;
}

export interface WorkerTokenOptions {
  /**
   * Owner of the token file. The backend container runs as root while the
   * worker runs as uid/gid 1000 (PUID/PGID): a root-owned 0600 file is
   * unreadable for the worker (seen live, L23). When the process is root the
   * file is chowned to this owner, on every start, so an older root-owned file
   * is repaired too.
   */
  owner?: TokenOwner;
  /** Injectable for tests; defaults to `process.getuid`. */
  getuid?: () => number;
  /** Injectable for tests; defaults to `fs.chownSync`. */
  chown?: (file: string, uid: number, gid: number) => void;
}

export function resolveWorkerToken(
  configured: string | undefined,
  dataDir: string,
  options: WorkerTokenOptions = {},
): string {
  const token = readOrCreate(configured, dataDir);
  const file = workerTokenPath(dataDir);
  if (options.owner && fs.existsSync(file)) {
    const getuid = options.getuid ?? process.getuid?.bind(process);
    if (getuid?.() === 0) {
      const chown = options.chown ?? fs.chownSync;
      try {
        chown(file, options.owner.uid, options.owner.gid);
      } catch {
        // Not fatal: the worker can still use WORKER_TOKEN from the env.
      }
    }
  }
  return token;
}

function readOrCreate(configured: string | undefined, dataDir: string): string {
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
