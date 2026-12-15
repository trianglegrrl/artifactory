import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ValidationError } from '../core/errors';
import type { BlobStore } from '../core/types';

const HASH_PATTERN = /^[0-9a-f]{64}$/;

function blobPath(dir: string, hash: string): string {
  if (!HASH_PATTERN.test(hash)) {
    throw new ValidationError('Blob hash must be 64 lowercase hex characters.');
  }
  return join(dir, hash.slice(0, 2), hash);
}

export function openNodeBlobs(dir: string): BlobStore {
  return {
    async put(hash, bytes) {
      const path = blobPath(dir, hash);
      await mkdir(dirname(path), { recursive: true });
      const temp = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, bytes);
        await rename(temp, path);
      } catch (err) {
        await rm(temp, { force: true });
        throw err;
      }
    },
    async get(hash) {
      const path = blobPath(dir, hash);
      try {
        return new Uint8Array(await readFile(path));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
    },
    async delete(hash) {
      await rm(blobPath(dir, hash), { force: true });
    },
  };
}
