import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  WORKER_TOKEN_FILENAME,
  resolveWorkerToken,
  workerTokenPath,
} from '../src/worker-token.js';

let dataDir: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-worker-token-'));
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('resolveWorkerToken', () => {
  it('uses the configured token and writes no file', () => {
    const token = resolveWorkerToken('  configured-secret  ', dataDir);

    expect(token).toBe('configured-secret');
    expect(fs.existsSync(workerTokenPath(dataDir))).toBe(false);
  });

  it('creates a random token file once and reuses it', () => {
    const file = path.join(dataDir, WORKER_TOKEN_FILENAME);
    expect(fs.existsSync(file)).toBe(false);

    const first = resolveWorkerToken(undefined, dataDir);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.readFileSync(file, 'utf8').trim()).toBe(first);

    const second = resolveWorkerToken('', dataDir);
    expect(second).toBe(first);
    // Regenerating would silently lock the running worker out.
    expect(fs.readFileSync(file, 'utf8').trim()).toBe(first);
  });

  it('treats a blank token file as missing and replaces it', () => {
    const file = path.join(dataDir, WORKER_TOKEN_FILENAME);
    fs.writeFileSync(file, '   \n');

    const token = resolveWorkerToken('', dataDir);

    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.readFileSync(file, 'utf8').trim()).toBe(token);
  });

  it('creates the data directory when it does not exist yet', () => {
    const nested = path.join(dataDir, 'nested', 'data');

    const token = resolveWorkerToken(undefined, nested);

    expect(fs.existsSync(path.join(nested, WORKER_TOKEN_FILENAME))).toBe(true);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
  });

  it.skipIf(process.platform === 'win32')(
    'writes the token file with mode 600',
    () => {
      resolveWorkerToken(undefined, dataDir);

      const mode = fs.statSync(workerTokenPath(dataDir)).mode & 0o777;
      expect(mode).toBe(0o600);
    },
  );
});
