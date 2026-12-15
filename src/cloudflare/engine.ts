import { DurableObject } from 'cloudflare:workers';
import { ConflictError, NotFoundError, ValidationError } from '../core/errors';
import { checkStatements, MAX_ROWS } from '../core/sql-guard';
import type { DatabaseEngine, Statement, StatementResult, TableSchema } from '../core/types';

const ID_PATTERN = /^[a-z0-9]+$/;
const META_TABLE = '__artifactory_meta';
const INTERNAL_TABLES: ReadonlySet<string> = new Set([META_TABLE, '__cf_kv', '__miniflare_do_name']);
const isHidden = (name: string): boolean => INTERNAL_TABLES.has(name) || /^(sqlite_|_cf_)/.test(name);

/** workerd appends the SQLite result code to the message, for example "no such table: t: SQLITE_ERROR". */
const BAD_INPUT_MESSAGE =
  /SQLITE_(ERROR|CONSTRAINT|MISMATCH|RANGE|TOOBIG|AUTH)\b|parameter bindings|multiple SQL statements|To execute a transaction/;

type ErrorName = 'NotFoundError' | 'ConflictError' | 'ValidationError';

/** Errors lose their class across Durable Object RPC, so results carry the error kind explicitly. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; error: ErrorName; message: string };

const ERRORS: Record<ErrorName, new (message: string) => Error> = {
  NotFoundError, ConflictError, ValidationError,
};

function toOutcome<T>(run: () => T): Outcome<T> {
  try {
    return { ok: true, value: run() };
  } catch (err) {
    if (err instanceof NotFoundError || err instanceof ConflictError || err instanceof ValidationError) {
      return { ok: false, error: err.name as ErrorName, message: err.message };
    }
    if (isBadInput(err)) return { ok: false, error: 'ValidationError', message: (err as Error).message };
    throw err;
  }
}

function unwrap<T>(outcome: Outcome<T>): T {
  if (outcome.ok) return outcome.value;
  throw new ERRORS[outcome.error](outcome.message);
}

/** True for errors caused by the caller's SQL or parameters, as opposed to storage or resource failures. */
function isBadInput(err: unknown): boolean {
  if (err instanceof TypeError || err instanceof RangeError) return true;
  return err instanceof Error && BAD_INPUT_MESSAGE.test(err.message);
}

function toJsonSafe(v: unknown): unknown {
  return v instanceof ArrayBuffer ? new Uint8Array(v) : v;
}

function toBindable(v: unknown): unknown {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'bigint') {
    if (Number.isSafeInteger(Number(v))) return Number(v);
    throw new ValidationError('Integer parameters must be between -(2^53 - 1) and 2^53 - 1.');
  }
  if (v === null || v instanceof Uint8Array || typeof v === 'string' || typeof v === 'number') return v;
  throw new ValidationError('Parameters must be strings, numbers, booleans, null, or bytes.');
}

const totalChanges = (sql: SqlStorage): number =>
  sql.exec<{ n: number }>('SELECT total_changes() AS n').one().n;

function runStatement(sql: SqlStorage, s: Statement): StatementResult {
  const params = (s.params ?? []).map(toBindable);
  const before = totalChanges(sql);
  const cursor = sql.exec(s.sql, ...params);
  const rows: unknown[][] = [];
  let truncated = false;
  for (const row of cursor.raw()) {
    if (rows.length === MAX_ROWS) {
      truncated = true;
      break;
    }
    rows.push(row.map(toJsonSafe));
  }
  // total_changes counts only rows changed by INSERT, UPDATE, and DELETE; the cursor's own count includes DDL.
  return { columns: cursor.columnNames, rows, rowsWritten: totalChanges(sql) - before, truncated };
}

type IndexRow = { name: string; unique: number };
type ColumnRow = { name: string; type: string; notnull: number; pk: number };

function readSchema(sql: SqlStorage): TableSchema[] {
  const tables = sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").toArray();
  return tables
    .filter((t) => !isHidden(t.name))
    .map(({ name }) => ({
      name,
      columns: sql.exec<ColumnRow>('SELECT name, type, "notnull", pk FROM pragma_table_info(?) ORDER BY cid', name)
        .toArray()
        .map((c) => ({ name: c.name, type: c.type, notNull: c.notnull === 1, primaryKey: c.pk > 0 })),
      indexes: sql.exec<IndexRow>('SELECT name, "unique" FROM pragma_index_list(?) ORDER BY seq', name)
        .toArray()
        .map((ix) => ({
          name: ix.name,
          unique: ix.unique === 1,
          columns: sql.exec<{ name: string }>('SELECT name FROM pragma_index_info(?) ORDER BY seqno', ix.name)
            .toArray().map((c) => c.name),
        })),
    }));
}

/** One shared database. A marker row in __artifactory_meta records that `init` ran. */
export class SharedDatabase extends DurableObject {
  private get sql(): SqlStorage {
    return this.ctx.storage.sql;
  }

  private hasMarker(): boolean {
    const found = this.sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '${META_TABLE}'`).toArray();
    return found.length > 0 && this.sql.exec(`SELECT 1 FROM ${META_TABLE} WHERE id = 1`).toArray().length > 0;
  }

  private assertExists(): void {
    if (!this.hasMarker()) throw new NotFoundError('Database does not exist.');
  }

  init(): Outcome<void> {
    return toOutcome(() => {
      if (this.hasMarker()) throw new ConflictError('Database already exists.');
      this.ctx.storage.transactionSync(() => {
        this.sql.exec(`CREATE TABLE IF NOT EXISTS ${META_TABLE} (id INTEGER PRIMARY KEY CHECK (id = 1), created_at TEXT NOT NULL)`);
        this.sql.exec(`INSERT INTO ${META_TABLE} (id, created_at) VALUES (1, ?)`, new Date().toISOString());
      });
    });
  }

  async destroy(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  exec(statements: Statement[]): Outcome<StatementResult[]> {
    return toOutcome(() => {
      checkStatements(statements);
      this.assertExists();
      return this.ctx.storage.transactionSync(() => {
        const results = statements.map((s) => runStatement(this.sql, s));
        if (!this.hasMarker()) throw new ValidationError(`Statements must not change the ${META_TABLE} table.`);
        return results;
      });
    });
  }

  schema(): Outcome<TableSchema[]> {
    return toOutcome(() => {
      this.assertExists();
      return readSchema(this.sql);
    });
  }
}

function assertId(id: string): void {
  if (!ID_PATTERN.test(id)) throw new ValidationError('Database id must match [a-z0-9]+.');
}

export function openDurableEngine(ns: DurableObjectNamespace<SharedDatabase>): DatabaseEngine {
  const stub = (id: string) => {
    assertId(id);
    return ns.get(ns.idFromName(id));
  };
  return {
    async create(id) {
      unwrap(await stub(id).init());
    },
    async drop(id) {
      await stub(id).destroy();
    },
    async exec(id, statements) {
      return unwrap(await stub(id).exec(statements));
    },
    async schema(id) {
      return unwrap(await stub(id).schema());
    },
  };
}
