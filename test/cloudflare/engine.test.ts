import { reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, test } from 'vitest';
import { ValidationError } from '../../src/core/errors';
import { openDurableEngine } from '../../src/cloudflare/engine';
import { describeDatabaseEngine } from '../contract/database-engine';

describeDatabaseEngine('cloudflare durable object', async () => {
  await reset();
  return openDurableEngine(env.SHARED_DB);
}, { exactLargeIntegers: false });

describe('durable engine id validation', () => {
  const bad = ['../x', 'A1', 'a-b', '', 'a.b', 'a/b'];

  test.each(bad)('rejects %j', async (id) => {
    const e = openDurableEngine(env.SHARED_DB);
    await expect(e.create(id)).rejects.toBeInstanceOf(ValidationError);
    await expect(e.drop(id)).rejects.toBeInstanceOf(ValidationError);
    await expect(e.exec(id, [{ sql: 'SELECT 1' }])).rejects.toBeInstanceOf(ValidationError);
    await expect(e.schema(id)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('durable engine guards its marker table', () => {
  test('a statement that drops the marker table rolls back', async () => {
    await reset();
    const e = openDurableEngine(env.SHARED_DB);
    await e.create('d1');
    await expect(e.exec('d1', [{ sql: 'DROP TABLE __artifactory_meta' }])).rejects.toBeInstanceOf(ValidationError);
    await expect(e.exec('d1', [{ sql: 'SELECT 1' }])).resolves.toHaveLength(1);
  });
});

const ATTACKS = [
  "SELECT $a(--);PRAGMA temp_store_directory='/tmp'",
  "SELECT $a(/*);ATTACH DATABASE 'x' AS y;--*/",
];

describe('TCL-variable attacks', () => {
  test.each(ATTACKS)('the engine rejects %j before it reaches SQLite', async (sql) => {
    await reset();
    const e = openDurableEngine(env.SHARED_DB);
    await e.create('d1');
    await expect(e.exec('d1', [{ sql }])).rejects.toThrow(/Named variables|PRAGMA is unavailable/);
  });
});

describe('durable engine schema', () => {
  test('hides only internal tables, not user tables with similar names', async () => {
    await reset();
    const e = openDurableEngine(env.SHARED_DB);
    await e.create('d1');
    await e.exec('d1', [
      { sql: 'CREATE TABLE __cf_mine (n INTEGER)' },
      { sql: 'CREATE TABLE __miniflare_mine (n INTEGER)' },
      { sql: 'CREATE TABLE __artifactory_meta_copy (n INTEGER)' },
    ]);
    expect((await e.schema('d1')).map((t) => t.name)).toEqual(['__artifactory_meta_copy', '__cf_mine', '__miniflare_mine']);
  });
});
