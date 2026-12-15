import { ValidationError } from '../core/errors';
import type { BlobStore } from '../core/types';

const HASH_PATTERN = /^[0-9a-f]{64}$/;

function key(hash: string): string {
  if (!HASH_PATTERN.test(hash)) {
    throw new ValidationError('Blob hash must be 64 lowercase hex characters.');
  }
  return hash;
}

export function openR2Blobs(bucket: R2Bucket): BlobStore {
  return {
    async put(hash, bytes) {
      await bucket.put(key(hash), bytes);
    },
    async get(hash) {
      const object = await bucket.get(key(hash));
      return object === null ? null : new Uint8Array(await object.arrayBuffer());
    },
    async delete(hash) {
      await bucket.delete(key(hash));
    },
  };
}
