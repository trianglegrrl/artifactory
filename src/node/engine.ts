import Database from 'better-sqlite3';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConflictError, NotFoundError, ValidationError } from '../core/errors';
import { isHiddenTable, META_TABLE } from '../core/internal-tables';
import { checkStatements, MAX_ROWS } from '../core/sql-guard';
import type { DatabaseEngine, Statement, StatementResult, TableSchema } from '../core/types';

const ID_PATTERN = /^[a-z0-9]+$/;

const BAD_INPUT_CODES = /^SQLITE_(ERROR|CONSTRAINT.*|MISMATCH|RANGE|TOOBIG)$/;

const toJsonSafe = (v: unknown): unknown => {
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (Buffer.isBuffer(v)) return new Uint8Array(v);
  return v;
};

function toBindable(v: unknown): unknown {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (v === null || ['string', 'number', 'bigint'].includes(typeof v)) return v;
  throw new ValidationError('Parameters must be strings, numbers, booleans, null, or bytes.');
}

const totalChanges = (db: Database.Database): number =>
  db.prepare('SELECT total_changes()').pluck().get() as number;

function runStatement(db: Database.Database, s: Statement): StatementResult {
  const stmt = db.prepare(s.sql).safeIntegers(true);
  const params = (s.params ?? []).map(toBindable);
  const before = totalChanges(db);
  const rows: unknown[][] = [];
  let truncated = false;
  if (stmt.reader) {
    for (const row of stmt.raw(true).iterate(...params) as Iterable<unknown[]>) {
      if (rows.length === MAX_ROWS) {
        truncated = true;
        break;
      }
      rows.push(row.map(toJsonSafe));
    }
  } else {
    stmt.run(...params);
  }
  const columns = stmt.reader ? stmt.columns().map((c) => c.name) : [];
  return { columns, rows, rowsWritten: totalChanges(db) - before, truncated };
}

/** SQLite compares table names without regard to ASCII case. */
const hasMetaTable = (db: Database.Database): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE lower(name) = ?").get(META_TABLE) !== undefined;

/**
 * Runs the statements in one transaction. Throws ValidationError and runs nothing further if a statement ends
 * the transaction; this backs up the SQL guard, since SQLite refuses ATTACH and VACUUM only inside a transaction.
 * Rolls back a batch that creates the reserved marker table, as the Cloudflare engine, where it exists, does.
 */
export function runBatch(db: Database.Database, statements: Statement[]): StatementResult[] {
  return db.transaction(() => {
    const results = statements.map((s) => {
      const result = runStatement(db, s);
      if (!db.inTransaction) throw new ValidationError('A statement ended the transaction.');
      return result;
    });
    if (hasMetaTable(db)) throw new ValidationError(`The table name ${META_TABLE} is reserved.`);
    return results;
  })();
}

/** True for errors caused by the caller's SQL or parameters, as opposed to I/O or resource failures. */
function isBadInput(err: unknown): boolean {
  if (err instanceof ValidationError) return false;
  if (err instanceof TypeError || err instanceof RangeError) return true;
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && BAD_INPUT_CODES.test(code);
}

function assertId(id: string): void {
  if (!ID_PATTERN.test(id)) throw new ValidationError('Database id must match [a-z0-9]+.');
}

export function openNodeEngine(dir: string): DatabaseEngine {
  const fileFor = (id: string): string => join(dir, `${id}.sqlite`);

  const open = (id: string): Database.Database => {
    assertId(id);
    if (!existsSync(fileFor(id))) throw new NotFoundError(`Database ${id} does not exist.`);
    return new Database(fileFor(id), { fileMustExist: true });
  };

  const withDb = <T>(id: string, fn: (db: Database.Database) => T): T => {
    const db = open(id);
    try {
      return fn(db);
    } catch (err) {
      throw isBadInput(err) ? new ValidationError((err as Error).message) : err;
    } finally {
      db.close();
    }
  };

  return {
    async create(id) {
      assertId(id);
      mkdirSync(dir, { recursive: true });
      try {
        writeFileSync(fileFor(id), '', { flag: 'wx' });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new ConflictError(`Database ${id} already exists.`);
        throw err;
      }
    },
    async drop(id) {
      assertId(id);
      for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(fileFor(id) + suffix, { force: true });
    },
    async exec(id, statements) {
      checkStatements(statements);
      return withDb(id, (db) => runBatch(db, statements));
    },
    async schema(id) {
      return withDb(id, readSchema);
    },
  };
}

function readSchema(db: Database.Database): TableSchema[] {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[];
  return tables
    .filter((t) => !isHiddenTable(t.name))
    .map(({ name }) => {
      const columns = (db.prepare('SELECT name, type, "notnull", pk FROM pragma_table_info(?) ORDER BY cid').all(name) as
        { name: string; type: string; notnull: number; pk: number }[])
        .map((c) => ({ name: c.name, type: c.type, notNull: c.notnull === 1, primaryKey: c.pk > 0 }));
      const indexes = (db.prepare('SELECT name, "unique" FROM pragma_index_list(?) ORDER BY seq').all(name) as
        { name: string; unique: number }[])
        .map((ix) => ({
          name: ix.name,
          unique: ix.unique === 1,
          columns: (db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(ix.name) as { name: string }[])
            .map((c) => c.name),
        }));
      return { name, columns, indexes };
    });
}
