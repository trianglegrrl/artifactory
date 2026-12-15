import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { createService } from '../../src/core/service';
import { loadConfig, type Config } from '../../src/http/config';
import type { AppDeps } from '../../src/http/management';
import { openNodeBlobs } from '../../src/node/blobs';
import { openNodeEngine } from '../../src/node/engine';
import { openNodeMetadata } from '../../src/node/metadata';

export const LAPTOP_SECRET = 'l'.repeat(32);
export const DESK_SECRET = 'd'.repeat(32);

export const baseEnv = {
  BASE_URL: 'http://localhost:8787', CONTENT_URL: 'http://127.0.0.1:8788', AUTH_MODE: 'mock',
  ALLOWED_EMAILS: 'a@x.com', ALLOWED_ACCOUNTS: 'a@x.com,b@x.com',
  SESSION_SECRET: 's'.repeat(32), MACHINE_SECRETS: `laptop:${LAPTOP_SECRET},desk:${DESK_SECRET}`,
};

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Creates temporary adapters that the next afterEach hook removes. */
export async function testDeps(overrides: Partial<Config> = {}): Promise<AppDeps> {
  const dir = mkdtempSync(join(tmpdir(), 'artifactory-http-'));
  tempDirs.push(dir);
  const meta = openNodeMetadata(':memory:', 'migrations');
  const blobs = openNodeBlobs(join(dir, 'blobs'));
  const engine = openNodeEngine(join(dir, 'dbs'));
  const config: Config = { ...loadConfig(baseEnv), ...overrides };
  let counter = 0;
  const now = () => new Date('2026-01-02T03:04:05.000Z');
  const service = createService({
    meta, blobs, engine, now, newId: () => `id${String(++counter).padStart(10, '0')}`, contentUrl: config.contentUrl,
  });
  return { service, meta, config, now };
}
