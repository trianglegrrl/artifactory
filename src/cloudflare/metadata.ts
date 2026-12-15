import { drizzle } from 'drizzle-orm/d1';
import type { BatchItem } from 'drizzle-orm/batch';
import { createMetadataStore } from '../core/metadata-store';
import type { MetadataStore } from '../core/types';

/** Migrations run before the Worker starts, through `wrangler d1 migrations apply`. */
export function openD1Metadata(db: D1Database): MetadataStore {
  const d = drizzle(db);
  return createMetadataStore(d, async (queries) => {
    if (queries.length === 0) return;
    // D1 runs a batch as one transaction and rolls it back when any statement fails.
    const [first, ...rest] = queries as unknown as BatchItem<'sqlite'>[];
    await d.batch([first, ...rest]);
  });
}
