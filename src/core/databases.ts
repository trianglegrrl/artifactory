import { NotFoundError } from './errors';
import { checkDatabaseName } from './ids';
import { firstWord } from './sql-guard';
import type {
  Actor, DatabaseEngine, DatabaseRecord, MetadataStore, Statement, StatementResult, TableSchema,
} from './types';

export type DatabaseDeps = {
  meta: MetadataStore;
  engine: DatabaseEngine;
  now: () => Date;
  newId: () => string;
};

const MAX_DETAIL_LENGTH = 500;
const SCHEMA_CHANGE_WORDS: ReadonlySet<string> = new Set(['CREATE', 'DROP', 'ALTER']);

async function audit(d: DatabaseDeps, actor: Actor, action: string, target: string, detail: string | null = null) {
  await d.meta.addAudit({
    at: d.now().toISOString(), machine: actor.machine, account: actor.account, action, target, detail,
  });
}

function targetOf(actor: Actor, project: string, name: string): string {
  const base = `${project}/${name}`;
  return actor.artifactId ? `${base} via ${actor.artifactId}` : base;
}

async function requireDatabase(d: DatabaseDeps, project: string, name: string): Promise<DatabaseRecord> {
  const record = await d.meta.getDatabase(project, name);
  if (!record) throw new NotFoundError(`Database "${name}" does not exist in project "${project}".`);
  return record;
}

export async function dbCreate(d: DatabaseDeps, actor: Actor, project: string, name: string): Promise<DatabaseRecord> {
  checkDatabaseName(name);
  if (!(await d.meta.getProject(project))) throw new NotFoundError(`Project "${project}" does not exist.`);
  const record: DatabaseRecord = {
    id: d.newId(), project, name, account: actor.account, machine: actor.machine, createdAt: d.now().toISOString(),
  };
  await d.meta.createDatabase(record);
  try {
    await d.engine.create(record.id);
  } catch (err) {
    await d.meta.deleteDatabase(record.id);
    throw err;
  }
  await audit(d, actor, 'database.create', targetOf(actor, project, name));
  return record;
}

export function dbList(d: DatabaseDeps, project: string): Promise<DatabaseRecord[]> {
  return d.meta.listDatabases(project);
}

export async function dbDrop(d: DatabaseDeps, actor: Actor, project: string, name: string): Promise<void> {
  const record = await requireDatabase(d, project, name);
  // Delete the record first so a failed engine drop never leaves a record that points at missing data.
  await d.meta.deleteDatabase(record.id);
  await d.engine.drop(record.id);
  await audit(d, actor, 'database.drop', targetOf(actor, project, name));
}

/** Schema changes report no written rows, so they count as writes by their first word. */
const isWrite = (s: Statement, r: StatementResult | undefined): boolean =>
  (r?.rowsWritten ?? 0) > 0 || SCHEMA_CHANGE_WORDS.has(firstWord(s.sql));

/** The SQL of the statements that changed rows or schema, joined and truncated; never includes bound parameters. */
function writeDetail(statements: Statement[], results: StatementResult[]): string | null {
  const written = statements.filter((s, i) => isWrite(s, results[i])).map((s) => s.sql);
  return written.length > 0 ? written.join('; ').slice(0, MAX_DETAIL_LENGTH) : null;
}

/** Walks `cause` to the driver error's code. */
function rootCode(err: unknown): string | undefined {
  let current: unknown = err;
  let code: string | undefined;
  for (let depth = 0; current && typeof current === 'object' && depth < 10; depth += 1) {
    const c = (current as { code?: unknown }).code;
    if (typeof c === 'string' || typeof c === 'number') code = String(c);
    current = (current as { cause?: unknown }).cause;
  }
  return code;
}

/** One line with no message, SQL, or parameters: driver errors embed all three. */
function auditFailureLine(action: string, target: string, err: unknown): string {
  const name = err instanceof Error ? err.name : typeof err;
  const code = rootCode(err);
  return `Audit write failed: action=${action} target=${target} error=${name}${code ? ` code=${code}` : ''}`;
}

export async function dbQuery(
  d: DatabaseDeps, actor: Actor, project: string, name: string, statements: Statement[],
): Promise<StatementResult[]> {
  const record = await requireDatabase(d, project, name);
  const results = await d.engine.exec(record.id, statements);
  const detail = writeDetail(statements, results);
  if (detail !== null) {
    try {
      await audit(d, actor, 'database.write', targetOf(actor, project, name), detail);
    } catch (err) {
      // The write already committed; the caller still gets its result.
      console.error(auditFailureLine('database.write', targetOf(actor, project, name), err));
    }
  }
  return results;
}

export async function dbSchema(d: DatabaseDeps, project: string, name: string): Promise<TableSchema[]> {
  const record = await requireDatabase(d, project, name);
  return d.engine.schema(record.id);
}

export function databaseMethods(d: DatabaseDeps) {
  return {
    dbCreate: (actor: Actor, project: string, name: string) => dbCreate(d, actor, project, name),
    dbList: (project: string) => dbList(d, project),
    dbDrop: (actor: Actor, project: string, name: string) => dbDrop(d, actor, project, name),
    dbQuery: (actor: Actor, project: string, name: string, statements: Statement[]) =>
      dbQuery(d, actor, project, name, statements),
    dbSchema: (project: string, name: string) => dbSchema(d, project, name),
  };
}
