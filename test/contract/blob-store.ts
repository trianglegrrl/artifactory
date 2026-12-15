import { beforeEach, describe, expect, test } from 'vitest';
import type { BlobStore } from '../../src/core/types';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

export function describeBlobStore(name: string, make: () => Promise<BlobStore>): void {
  describe(`BlobStore contract: ${name}`, () => {
    let store: BlobStore;

    beforeEach(async () => {
      store = await make();
    });

    test('round-trips bytes including a zero byte', async () => {
      const bytes = new Uint8Array([1, 0, 2, 255, 0]);
      await store.put(HASH_A, bytes);
      expect(Array.from((await store.get(HASH_A)) ?? [])).toEqual([1, 0, 2, 255, 0]);
    });

    test('get of an unknown hash returns null', async () => {
      expect(await store.get(HASH_B)).toBeNull();
    });

    test('put twice succeeds', async () => {
      await store.put(HASH_A, new Uint8Array([7]));
      await store.put(HASH_A, new Uint8Array([7]));
      expect(Array.from((await store.get(HASH_A)) ?? [])).toEqual([7]);
    });

    test('delete then get returns null', async () => {
      await store.put(HASH_A, new Uint8Array([7]));
      await store.delete(HASH_A);
      expect(await store.get(HASH_A)).toBeNull();
    });

    test('delete of an unknown hash resolves', async () => {
      await expect(store.delete(HASH_B)).resolves.toBeUndefined();
    });
  });
}
