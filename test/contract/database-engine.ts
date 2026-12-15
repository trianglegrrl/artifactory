import { beforeEach, describe, expect, test } from 'vitest';
import { ConflictError, NotFoundError, ValidationError } from '../../src/core/errors';
import { isHiddenTable } from '../../src/core/internal-tables';
import type { DatabaseEngine } from '../../src/core/types';

export type EngineContractOptions = {
  /** False on runtimes that return integers beyond Number.MAX_SAFE_INTEGER as rounded numbers. Defaults to true. */
  exactLargeIntegers?: boolean;
};

export function describeDatabaseEngine(
  name: string, make: () => Promise<DatabaseEngine>, opts: EngineContractOptions = {},
): void {
  const exactLargeIntegers = opts.exactLargeIntegers ?? true;
  describe(`DatabaseEngine contract: ${name}`, () => {
    let e: DatabaseEngine;

    beforeEach(async () => {
      e = await make();
    });

    test('exec returns columns, rows, and rowsWritten', async () => {
      await e.create('d1');
      const [c, i, s] = await e.exec('d1', [
        { sql: 'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT NOT NULL)' },
        { sql: 'INSERT INTO t (name) VALUES (?), (?)', params: ['a', 'b'] },
        { sql: 'SELECT id, name FROM t ORDER BY id' },
      ]);
      expect(c.rowsWritten).toBe(0);
      expect(i.rowsWritten).toBe(2);
      expect(s).toMatchObject({ columns: ['id', 'name'], rows: [[1, 'a'], [2, 'b']], rowsWritten: 0, truncated: false });
    });

    test('rowsWritten counts rows changed by RETURNING statements', async () => {
      await e.create('d1');
      await e.exec('d1', [{ sql: 'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT NOT NULL)' }]);
      const [ins, upd, sel] = await e.exec('d1', [
        { sql: "INSERT INTO t (name) VALUES ('a'), ('b') RETURNING id" },
        { sql: "UPDATE t SET name = 'z' RETURNING id, name" },
        { sql: 'SELECT id FROM t' },
      ]);
      expect(ins).toMatchObject({ columns: ['id'], rows: [[1], [2]], rowsWritten: 2 });
      expect(upd).toMatchObject({ rows: [[1, 'z'], [2, 'z']], rowsWritten: 2 });
      expect(sel.rowsWritten).toBe(0);
    });

    test('rowsWritten is at least the rows changed and 0 when none change', async () => {
      await e.create('d1');
      await e.exec('d1', [{ sql: 'CREATE TABLE t (n INTEGER)' }]);
      const [ins, none, del] = await e.exec('d1', [
        { sql: 'INSERT INTO t VALUES (1), (2), (3)' },
        { sql: 'UPDATE t SET n = 0 WHERE n = 99' },
        { sql: 'DELETE FROM t WHERE n > 1' },
      ]);
      expect(ins.rowsWritten).toBeGreaterThanOrEqual(3);
      expect(none.rowsWritten).toBe(0);
      expect(del.rowsWritten).toBeGreaterThanOrEqual(2);
    });

    test('PRAGMA table-valued functions are rejected', async () => {
      await e.create('d1');
      await expect(e.exec('d1', [{ sql: 'SELECT * FROM pragma_database_list' }])).rejects.toBeInstanceOf(ValidationError);
    });

    test('create on an existing id throws ConflictError', async () => {
      await e.create('d1');
      await expect(e.create('d1')).rejects.toBeInstanceOf(ConflictError);
    });

    test('a failing statement rolls back the whole list', async () => {
      await e.create('d1');
      await e.exec('d1', [{ sql: 'CREATE TABLE t (id INTEGER PRIMARY KEY)' }]);
      await expect(e.exec('d1', [
        { sql: 'INSERT INTO t (id) VALUES (1)' },
        { sql: 'INSERT INTO t (id) VALUES (1)' },
      ])).rejects.toBeInstanceOf(ValidationError);
      const [s] = await e.exec('d1', [{ sql: 'SELECT count(*) FROM t' }]);
      expect(s.rows).toEqual([[0]]);
    });

    test('truncates at 1000 rows and sets the flag', async () => {
      await e.create('d1');
      await e.exec('d1', [{ sql: 'CREATE TABLE t (n INTEGER)' }]);
      await e.exec('d1', [{
        sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 1001) INSERT INTO t SELECT x FROM c',
      }]);
      const [s] = await e.exec('d1', [{ sql: 'SELECT n FROM t' }]);
      expect(s.rows).toHaveLength(1000);
      expect(s.truncated).toBe(true);
      const [exact] = await e.exec('d1', [{ sql: 'SELECT n FROM t LIMIT 1000' }]);
      expect(exact.truncated).toBe(false);
    });

    test('schema lists tables, columns, and indexes, hiding internal tables', async () => {
      await e.create('d1');
      await e.exec('d1', [
        { sql: 'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT NOT NULL, age INTEGER)' },
        { sql: 'CREATE UNIQUE INDEX t_name ON t (name)' },
        { sql: 'CREATE INDEX t_age_name ON t (age, name)' },
      ]);
      const schema = await e.schema('d1');
      expect(schema.map((t) => t.name)).toEqual(['t']);
      expect(schema.some((t) => isHiddenTable(t.name))).toBe(false);
      expect(schema[0].columns).toEqual([
        { name: 'id', type: 'INTEGER', notNull: false, primaryKey: true },
        { name: 'name', type: 'TEXT', notNull: true, primaryKey: false },
        { name: 'age', type: 'INTEGER', notNull: false, primaryKey: false },
      ]);
      expect(schema[0].indexes).toContainEqual({ name: 't_name', unique: true, columns: ['name'] });
      expect(schema[0].indexes).toContainEqual({ name: 't_age_name', unique: false, columns: ['age', 'name'] });
    });

    test('schema shows user tables that only resemble internal names', async () => {
      await e.create('d1');
      await e.exec('d1', [
        { sql: 'CREATE TABLE __cf_users (x INTEGER)' },
        { sql: 'CREATE TABLE __miniflare_notes (x INTEGER)' },
      ]);
      expect((await e.schema('d1')).map((t) => t.name)).toEqual(['__cf_users', '__miniflare_notes']);
    });

    test.each(['CREATE TABLE __artifactory_meta (x INTEGER)', 'CREATE TABLE __ARTIFACTORY_META (x INTEGER)'])(
      'the marker table name is reserved: %s fails and rolls back', async (sql) => {
        await e.create('d1');
        const batch = [{ sql: 'CREATE TABLE kept (x INTEGER)' }, { sql }];
        await expect(e.exec('d1', batch)).rejects.toBeInstanceOf(ValidationError);
        expect(await e.schema('d1')).toEqual([]);
      });

    test('databases are isolated', async () => {
      await e.create('d1');
      await e.create('d2');
      await e.exec('d1', [{ sql: 'CREATE TABLE only_in_d1 (x INTEGER)' }]);
      expect((await e.schema('d1')).map((t) => t.name)).toEqual(['only_in_d1']);
      expect(await e.schema('d2')).toEqual([]);
    });

    test('drop removes the data; exec on a dropped id throws NotFoundError', async () => {
      await e.create('d1');
      await e.exec('d1', [{ sql: 'CREATE TABLE t (x INTEGER)' }]);
      await e.drop('d1');
      await expect(e.exec('d1', [{ sql: 'SELECT 1' }])).rejects.toBeInstanceOf(NotFoundError);
      await e.create('d1');
      expect(await e.schema('d1')).toEqual([]);
    });

    test('exec on an unknown id throws NotFoundError', async () => {
      await expect(e.exec('nope', [{ sql: 'SELECT 1' }])).rejects.toBeInstanceOf(NotFoundError);
    });

    test('a SQL error surfaces as ValidationError with the SQLite message', async () => {
      await e.create('d1');
      await expect(e.exec('d1', [{ sql: 'SELECT * FROM missing' }])).rejects.toThrow(/no such table: missing/);
      await expect(e.exec('d1', [{ sql: 'SELECT * FROM missing' }])).rejects.toBeInstanceOf(ValidationError);
    });

    test('guard rejections surface as ValidationError', async () => {
      await e.create('d1');
      await expect(e.exec('d1', [{ sql: 'PRAGMA user_version' }])).rejects.toBeInstanceOf(ValidationError);
    });

    test('TCL-style variables are rejected', async () => {
      await e.create('d1');
      await expect(e.exec('d1', [{ sql: 'SELECT $a(--)' }])).rejects.toBeInstanceOf(ValidationError);
      await expect(e.exec('d1', [{ sql: 'SELECT ?1$a(--)', params: ['x'] }])).rejects.toThrow(/Named variables/);
    });

    test('a batch that tries to leave its transaction is rejected and leaves no trace', async () => {
      await e.create('d1');
      await e.exec('d1', [{ sql: 'CREATE TABLE t (n INTEGER)' }]);
      await expect(e.exec('d1', [
        { sql: 'INSERT INTO t VALUES (1)' },
        { sql: '\uFEFFCOMMIT' },
        { sql: "\uFEFFATTACH DATABASE 'other.sqlite' AS v" },
      ])).rejects.toBeInstanceOf(ValidationError);
      const [s] = await e.exec('d1', [{ sql: 'SELECT count(*) FROM t' }]);
      expect(s.rows).toEqual([[0]]);
    });

    test('a statement stacked after a disguised trigger END is rejected and leaves no trace', async () => {
      await e.create('d1');
      await e.exec('d1', [{ sql: 'CREATE TABLE t (n INTEGER)' }]);
      await expect(e.exec('d1', [{
        sql: 'CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; \uFEFFEND; CREATE TABLE stacked (n); SELECT 1 AS end',
      }])).rejects.toBeInstanceOf(ValidationError);
      expect((await e.schema('d1')).map((t) => t.name)).toEqual(['t']);
      const [s] = await e.exec('d1', [{ sql: "SELECT count(*) FROM sqlite_master WHERE name IN ('tr', 'stacked')" }]);
      expect(s.rows).toEqual([[0]]);
    });

    test('binds bytes, booleans, and null and reads them back', async () => {
      await e.create('d1');
      const [s] = await e.exec('d1', [{
        sql: 'SELECT ?, ?, ?, ?', params: [new Uint8Array([1, 0, 255]), true, false, null],
      }]);
      const [bytes, yes, no, nothing] = s.rows[0];
      expect(bytes).toBeInstanceOf(Uint8Array);
      expect(Array.from(bytes as Uint8Array)).toEqual([1, 0, 255]);
      expect([yes, no, nothing]).toEqual([1, 0, null]);
    });

    test('a $ inside an identifier is part of the identifier, not a variable', async () => {
      await e.create('d1');
      const [s] = await e.exec('d1', [{ sql: 'SELECT x$a FROM (SELECT 7 AS "x$a")' }]);
      expect(s.rows).toEqual([[7]]);
    });

    test('returns safe integers as numbers and keeps blobs as bytes', async () => {
      await e.create('d1');
      const [s] = await e.exec('d1', [{ sql: 'SELECT 5 AS small, x\'0102\' AS b' }]);
      expect(s.rows[0][0]).toBe(5);
      expect(Array.from(s.rows[0][1] as Uint8Array)).toEqual([1, 2]);
    });

    if (exactLargeIntegers) {
      test('returns integers beyond the safe range as strings', async () => {
        await e.create('d1');
        const [s] = await e.exec('d1', [{ sql: 'SELECT 9007199254740993 AS big' }]);
        expect(s.rows[0][0]).toBe('9007199254740993');
      });
    } else {
      test('returns integers beyond the safe range as numbers', async () => {
        await e.create('d1');
        const [s] = await e.exec('d1', [{ sql: 'SELECT 9007199254740993 AS big' }]);
        expect(typeof s.rows[0][0]).toBe('number');
      });
    }
  });
}
