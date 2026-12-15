import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { ValidationError } from '../../src/core/errors';
import Database from 'better-sqlite3';
import { openNodeEngine, runBatch } from '../../src/node/engine';
import { describeDatabaseEngine } from '../contract/database-engine';

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'engine-'));
  dirs.push(dir);
  return dir;
};

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describeDatabaseEngine('node', async () => openNodeEngine(tempDir()));

describe('node engine id validation', () => {
  const bad = ['../x', 'A1', 'a-b', '', 'a.b', 'a/b'];

  test.each(bad)('rejects %j before touching the disk', async (id) => {
    const dir = tempDir();
    const e = openNodeEngine(dir);
    await expect(e.create(id)).rejects.toBeInstanceOf(ValidationError);
    await expect(e.drop(id)).rejects.toBeInstanceOf(ValidationError);
    await expect(e.exec(id, [{ sql: 'SELECT 1' }])).rejects.toBeInstanceOf(ValidationError);
    await expect(e.schema(id)).rejects.toBeInstanceOf(ValidationError);
    expect(existsSync(join(dir, '..', 'x.sqlite'))).toBe(false);
  });
});

describe('node engine cross-database defenses', () => {
  const setUpVictim = async () => {
    const dir = tempDir();
    const e = openNodeEngine(dir);
    await e.create('victim');
    await e.create('attacker');
    await e.exec('victim', [
      { sql: 'CREATE TABLE secrets (s TEXT)' },
      { sql: "INSERT INTO secrets VALUES ('original')" },
    ]);
    return { dir, e, victimFile: join(dir, 'victim.sqlite') };
  };

  const attack = (victimFile: string) => [
    { sql: '﻿COMMIT' },
    { sql: `﻿ATTACH DATABASE '${victimFile}' AS v` },
    { sql: "INSERT INTO v.secrets VALUES ('written-by-attacker')" },
  ];

  test('exec rejects the COMMIT-then-ATTACH batch and leaves the victim unchanged', async () => {
    const { e, victimFile } = await setUpVictim();
    await expect(e.exec('attacker', attack(victimFile))).rejects.toBeInstanceOf(ValidationError);
    const [s] = await e.exec('victim', [{ sql: 'SELECT s FROM secrets' }]);
    expect(s.rows).toEqual([['original']]);
  });

  test('without the guard, the batch runner stops at the statement that ends the transaction', async () => {
    const { dir, e, victimFile } = await setUpVictim();
    const db = new Database(join(dir, 'attacker.sqlite'));
    try {
      const plain = attack(victimFile).map((s) => ({ ...s, sql: s.sql.replace('﻿', '') }));
      expect(() => runBatch(db, plain)).toThrow(/A statement ended the transaction/);
      expect(() => runBatch(db, plain)).toThrow(ValidationError);
      expect(db.prepare('PRAGMA database_list').all()).toHaveLength(1);
    } finally {
      db.close();
    }
    const [s] = await e.exec('victim', [{ sql: 'SELECT s FROM secrets' }]);
    expect(s.rows).toEqual([['original']]);
  });
});
