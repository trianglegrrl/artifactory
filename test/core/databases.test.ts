import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ConflictError, NotFoundError, ValidationError } from '../../src/core/errors';
import { createService, type Service } from '../../src/core/service';
import type { Actor, DatabaseEngine, MetadataStore } from '../../src/core/types';
import { openNodeBlobs } from '../../src/node/blobs';
import { openNodeEngine } from '../../src/node/engine';
import { openNodeMetadata } from '../../src/node/metadata';

const actor: Actor = { account: 'a@x.com', machine: 'laptop' };
const page: Actor = { ...actor, artifactId: 'art123' };

let dir: string;
let meta: MetadataStore;
let engine: DatabaseEngine;
let svc: Service;
let counter: number;

function build(eng: DatabaseEngine = engine, m: MetadataStore = meta): Service {
  return createService({
    meta: m, blobs: openNodeBlobs(join(dir, 'blobs')), engine: eng,
    now: () => new Date('2026-01-02T03:04:05.000Z'),
    newId: () => `id${String(++counter).padStart(10, '0')}`,
    contentUrl: 'http://content.test',
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'artifactory-db-'));
  meta = openNodeMetadata(':memory:', 'migrations');
  engine = openNodeEngine(join(dir, 'dbs'));
  counter = 0;
  svc = build();
  await meta.createProject({ slug: 'p', name: 'p', createdAt: '2026-01-01T00:00:00.000Z' });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

async function withTable() {
  await svc.dbCreate(actor, 'p', 'd');
  await svc.dbQuery(actor, 'p', 'd', [{ sql: 'CREATE TABLE t (name TEXT)' }]);
}

describe('databases', () => {
  test('create, query, and schema work through the service', async () => {
    const rec = await svc.dbCreate(actor, 'p', 'd');
    expect(rec).toMatchObject({ project: 'p', name: 'd', account: 'a@x.com', machine: 'laptop' });
    expect(await svc.dbList('p')).toEqual([rec]);
    await svc.dbQuery(actor, 'p', 'd', [{ sql: 'CREATE TABLE t (name TEXT)' }]);
    await svc.dbQuery(actor, 'p', 'd', [{ sql: 'INSERT INTO t (name) VALUES (?)', params: ['x'] }]);
    const [res] = await svc.dbQuery(actor, 'p', 'd', [{ sql: 'SELECT name FROM t' }]);
    expect(res.rows).toEqual([['x']]);
    expect((await svc.dbSchema('p', 'd')).map((t) => t.name)).toEqual(['t']);
  });

  test('create fails for an unknown project and for a duplicate name', async () => {
    await expect(svc.dbCreate(actor, 'nope', 'd')).rejects.toBeInstanceOf(NotFoundError);
    await svc.dbCreate(actor, 'p', 'd');
    await expect(svc.dbCreate(actor, 'p', 'd')).rejects.toBeInstanceOf(ConflictError);
  });

  test('create rejects an invalid name', async () => {
    for (const bad of ['Bad Name', '1x', '']) {
      await expect(svc.dbCreate(actor, 'p', bad)).rejects.toBeInstanceOf(ValidationError);
    }
  });

  test('create removes the record when the engine create fails', async () => {
    const failing = svc2({ create: async () => { throw new Error('disk full'); } });
    await expect(failing.dbCreate(actor, 'p', 'd')).rejects.toThrow('disk full');
    expect(await meta.listDatabases('p')).toEqual([]);
  });

  test('query and schema on an unknown database throw NotFoundError', async () => {
    await expect(svc.dbQuery(actor, 'p', 'zz', [{ sql: 'SELECT 1' }])).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.dbSchema('p', 'zz')).rejects.toBeInstanceOf(NotFoundError);
  });

  test('a query that writes is audited with SQL truncated to 500 characters', async () => {
    await withTable();
    await svc.dbQuery(actor, 'p', 'd', [{ sql: `INSERT INTO t (name) VALUES ('${'x'.repeat(600)}')` }]);
    const [e] = await meta.listAudit(1);
    expect(e.action).toBe('database.write');
    expect(e.target).toBe('p/d');
    expect(e.detail).toHaveLength(500);
  });

  test('the audit detail lists only writing statements and never parameter values', async () => {
    await withTable();
    await svc.dbQuery(actor, 'p', 'd', [
      { sql: 'SELECT 1' }, { sql: 'INSERT INTO t (name) VALUES (?)', params: ['secret-value'] },
    ]);
    const [e] = await meta.listAudit(1);
    expect(e.detail).toBe('INSERT INTO t (name) VALUES (?)');
  });

  test.each([
    ['DROP TABLE t'],
    ['ALTER TABLE t ADD COLUMN c TEXT'],
    ['CREATE TABLE u (id)'],
    ['CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END'],
    ['/* c */ DROP TABLE t'],
  ])('DDL "%s" is audited as a write', async (sql) => {
    await withTable();
    await svc.dbQuery(actor, 'p', 'd', [{ sql }]);
    const [e] = await meta.listAudit(1);
    expect(e).toMatchObject({ action: 'database.write', target: 'p/d', detail: sql });
  });

  test('a batch mixing a SELECT and a DROP audits only the DROP', async () => {
    await withTable();
    await svc.dbQuery(actor, 'p', 'd', [{ sql: 'SELECT * FROM t' }, { sql: 'DROP TABLE t' }]);
    const [e] = await meta.listAudit(1);
    expect(e.detail).toBe('DROP TABLE t');
  });

  test('a query that only reads is not audited', async () => {
    await withTable();
    const before = await meta.listAudit(100);
    await svc.dbQuery(actor, 'p', 'd', [{ sql: 'SELECT * FROM t' }]);
    expect(await meta.listAudit(100)).toEqual(before);
  });

  test('a page actor is audited with its artifact id in the target', async () => {
    await withTable();
    await svc.dbQuery(page, 'p', 'd', [{ sql: "INSERT INTO t (name) VALUES ('a')" }]);
    const [e] = await meta.listAudit(1);
    expect(e.target).toBe('p/d via art123');
  });

  test('a failed audit write still returns the query result', async () => {
    await withTable();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = { ...meta, addAudit: async () => { throw new Error('audit down'); } } as MetadataStore;
    const res = await build(engine, broken).dbQuery(actor, 'p', 'd', [{ sql: "INSERT INTO t (name) VALUES ('a')" }]);
    expect(res[0].rowsWritten).toBe(1);
    expect(log).toHaveBeenCalledTimes(1);
  });

  test('the audit failure log carries no SQL, parameter, or message text', async () => {
    await withTable();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sql = 'INSERT INTO t (name) VALUES (?)';
    const cause = Object.assign(new Error(`failed ${sql} params topsecret-param`), { code: 'SQLITE_BUSY' });
    const err = new Error(`Failed query: ${sql} params: topsecret-param`, { cause });
    err.name = 'DrizzleQueryError';
    const broken = { ...meta, addAudit: async () => { throw err; } } as MetadataStore;
    await build(engine, broken).dbQuery(actor, 'p', 'd', [{ sql, params: ['topsecret-param'] }]);
    expect(log).toHaveBeenCalledTimes(1);
    const [line, ...rest] = log.mock.calls[0];
    expect(rest).toEqual([]);
    expect(line).toBe('Audit write failed: action=database.write target=p/d error=DrizzleQueryError code=SQLITE_BUSY');
  });

  test('drop removes the record and the data, and is audited', async () => {
    await withTable();
    await svc.dbDrop(actor, 'p', 'd');
    expect(await svc.dbList('p')).toEqual([]);
    const [e] = await meta.listAudit(1);
    expect(e).toMatchObject({ action: 'database.drop', target: 'p/d' });
    await expect(svc.dbDrop(actor, 'p', 'd')).rejects.toBeInstanceOf(NotFoundError);
    await svc.dbCreate(actor, 'p', 'd');
    await expect(svc.dbSchema('p', 'd')).resolves.toEqual([]);
  });
});

function svc2(over: Partial<DatabaseEngine>): Service {
  return build({ ...engine, ...over } as DatabaseEngine);
}
