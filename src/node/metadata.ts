import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMetadataStore, type RunnableQuery } from '../core/metadata-store';
import type { MetadataStore } from '../core/types';

/** Applies each `*.sql` file in name order once; `PRAGMA user_version` records how many have run. */
function migrate(sqlite: Database.Database, migrationsDir: string): void {
  const names = readdirSync(migrationsDir).filter((n) => n.endsWith('.sql')).sort();
  const applied = Number(sqlite.pragma('user_version', { simple: true }));
  names.slice(applied).forEach((name, i) => {
    const sqlText = readFileSync(join(migrationsDir, name), 'utf8');
    sqlite.transaction(() => {
      sqlite.exec(sqlText);
      sqlite.pragma(`user_version = ${applied + i + 1}`);
    })();
  });
}

/** A metadata store backed by one SQLite file; `close` releases the file handle. */
export type NodeMetadataStore = MetadataStore & { close(): void };

export function openNodeMetadata(file: string, migrationsDir: string): NodeMetadataStore {
  const sqlite = new Database(file);
  sqlite.pragma('journal_mode = WAL');
  migrate(sqlite, migrationsDir);
  const db = drizzle(sqlite);
  const runAll = sqlite.transaction((queries: RunnableQuery[]) => {
    for (const q of queries) q.run();
  });
  const store = createMetadataStore(db, async (queries) => runAll(queries));
  return { ...store, close: () => sqlite.close() };
}
