import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { ValidationError } from '../../src/core/errors';
import { openNodeBlobs } from '../../src/node/blobs';
import { describeBlobStore } from '../contract/blob-store';

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'blobs-'));
  dirs.push(dir);
  return dir;
};

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describeBlobStore('node', async () => openNodeBlobs(tempDir()));

describe('node blob store hash validation', () => {
  const bad = ['../../etc/passwd', 'abc', 'g'.repeat(64), 'A'.repeat(64), 'a'.repeat(65)];

  test.each(bad)('rejects %s on put, get, and delete', async (hash) => {
    const store = openNodeBlobs(tempDir());
    await expect(store.put(hash, new Uint8Array([1]))).rejects.toBeInstanceOf(ValidationError);
    await expect(store.get(hash)).rejects.toBeInstanceOf(ValidationError);
    await expect(store.delete(hash)).rejects.toBeInstanceOf(ValidationError);
  });
});
