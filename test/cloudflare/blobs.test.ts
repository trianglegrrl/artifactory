import { reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, test } from 'vitest';
import { ValidationError } from '../../src/core/errors';
import { openR2Blobs } from '../../src/cloudflare/blobs';
import { describeBlobStore } from '../contract/blob-store';

describeBlobStore('cloudflare r2', async () => {
  await reset();
  return openR2Blobs(env.BLOBS);
});

describe('r2 blob store hash validation', () => {
  const bad = ['../../etc/passwd', 'abc', 'g'.repeat(64), 'A'.repeat(64), 'a'.repeat(65)];

  test.each(bad)('rejects %s on put, get, and delete', async (hash) => {
    const store = openR2Blobs(env.BLOBS);
    await expect(store.put(hash, new Uint8Array([1]))).rejects.toBeInstanceOf(ValidationError);
    await expect(store.get(hash)).rejects.toBeInstanceOf(ValidationError);
    await expect(store.delete(hash)).rejects.toBeInstanceOf(ValidationError);
  });
});
