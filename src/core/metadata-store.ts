import { and, desc, eq, gte, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import { ConflictError, ValidationError } from './errors';
import * as s from './schema';
import type {
  Artifact, ArtifactFilter, ArtifactListing, AuditEntry, DatabaseRecord, FileRow, MetadataStore, Project, ProjectSummary, Version,
} from './types';

/** Any Drizzle SQLite database: sync better-sqlite3 or async D1. Queries are always awaited. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DrizzleSqlite = BaseSQLiteDatabase<'sync' | 'async', any, any>;

/** A write query that can run by itself; `atomic` runs a list of them as one unit. */
export type RunnableQuery = { run(): unknown };

export type Atomic = (queries: RunnableQuery[]) => Promise<void>;

const MAX_PARAMS = 90; // the platform allows 100 bound parameters per statement
const MAX_ROWS = 1000; // the platform returns at most 1,000 rows per statement
const FILE_COLUMNS = 6;
const FILES_PER_INSERT = Math.floor(MAX_PARAMS / FILE_COLUMNS);

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function causeMessages(err: unknown): string[] {
  const out: string[] = [];
  for (let e: unknown = err, depth = 0; e instanceof Error && depth < 5; e = e.cause, depth++) out.push(e.message);
  return out;
}

/** True for a SQLite unique or primary-key violation; `table` narrows it to one table. */
function isUniqueViolation(err: unknown, table?: string): boolean {
  return causeMessages(err).some((m) => /(UNIQUE|PRIMARY KEY) constraint failed/i.test(m)
    && (table === undefined || m.includes(`${table}.`)));
}

async function mapConflict<T>(run: () => Promise<T>, message: string, table?: string): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (isUniqueViolation(err, table)) throw new ConflictError(message, { cause: err });
    throw err;
  }
}

function assertUniquePaths(fileRows: readonly FileRow[]): void {
  const seen = new Set<string>();
  for (const f of fileRows) {
    if (seen.has(f.path)) throw new ValidationError(`Duplicate file path "${f.path}" in one version.`);
    seen.add(f.path);
  }
}

type Projects = Pick<MetadataStore, 'getProject' | 'listProjects' | 'createProject'>;
type Artifacts = Pick<MetadataStore,
  'getArtifact' | 'listArtifacts' | 'createVersion' | 'listVersions' | 'listFiles' | 'deleteArtifact'>;
type Databases = Pick<MetadataStore, 'getDatabase' | 'listDatabases' | 'createDatabase' | 'deleteDatabase'>;
type AuditAndCodes = Pick<MetadataStore, 'addAudit' | 'listAudit' | 'useCode'>;

function projectStore(db: DrizzleSqlite): Projects {
  return {
    async getProject(slug) {
      const rows: Project[] = await db.select().from(s.projects).where(eq(s.projects.slug, slug)).limit(1);
      return rows[0] ?? null;
    },

    async listProjects() {
      const rows: ProjectSummary[] = await db.select({
        slug: s.projects.slug,
        name: s.projects.name,
        createdAt: s.projects.createdAt,
        artifactCount: sql<number>`(select count(*) from ${s.artifacts} where ${s.artifacts.project} = ${s.projects.slug})`,
        databaseCount: sql<number>`(select count(*) from ${s.databases} where ${s.databases.project} = ${s.projects.slug})`,
        updatedAt: sql<string>`coalesce((select max(${s.artifacts.updatedAt}) from ${s.artifacts} where ${s.artifacts.project} = ${s.projects.slug}), ${s.projects.createdAt})`,
      }).from(s.projects).orderBy(s.projects.slug).limit(MAX_ROWS);
      return rows.map((r) => ({ ...r, artifactCount: Number(r.artifactCount), databaseCount: Number(r.databaseCount) }));
    },

    async createProject(p) {
      await mapConflict(async () => { await db.insert(s.projects).values(p); }, `Project "${p.slug}" already exists.`);
    },
  };
}

async function hashesOf(db: DrizzleSqlite, artifactId: string): Promise<string[]> {
  const hashes: string[] = [];
  for (;;) {
    const rows: { hash: string }[] = await db
      .selectDistinct({ hash: s.files.hash }).from(s.files)
      .where(eq(s.files.artifactId, artifactId)).orderBy(s.files.hash)
      .limit(MAX_ROWS).offset(hashes.length);
    hashes.push(...rows.map((r) => r.hash));
    if (rows.length < MAX_ROWS) return hashes;
  }
}

async function stillReferenced(db: DrizzleSqlite, hashes: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (const part of chunk(hashes, MAX_PARAMS)) {
    const rows: { hash: string }[] = await db
      .selectDistinct({ hash: s.files.hash }).from(s.files).where(inArray(s.files.hash, part));
    for (const r of rows) found.add(r.hash);
  }
  return found;
}

/** Uses instr, not LIKE: it has no wildcards to escape, and D1 limits a LIKE pattern to 50 bytes. */
function containsWord(word: string): SQL {
  return sql`(instr(lower(${s.artifacts.title}), lower(${word})) > 0 or instr(lower(${s.artifacts.description}), lower(${word})) > 0)`;
}

function filterConditions(f: ArtifactFilter): (SQL | undefined)[] {
  const { updatedAt, id, project } = s.artifacts;
  return [
    f.project === undefined ? undefined : eq(project, f.project),
    ...(f.words ?? []).map(containsWord),
    f.author === undefined ? undefined : sql`lower(${s.versions.account}) = lower(${f.author})`,
    f.updatedSince === undefined ? undefined : gte(updatedAt, f.updatedSince),
    f.updatedBefore === undefined ? undefined : lt(updatedAt, f.updatedBefore),
    f.after && or(lt(updatedAt, f.after.updatedAt), and(eq(updatedAt, f.after.updatedAt), lt(id, f.after.id))),
  ];
}

function artifactReads(db: DrizzleSqlite): Omit<Artifacts, 'createVersion' | 'deleteArtifact'> {
  return {
    async getArtifact(id) {
      const rows: Artifact[] = await db.select().from(s.artifacts).where(eq(s.artifacts.id, id)).limit(1);
      return rows[0] ?? null;
    },

    async listArtifacts(filter) {
      const rows: { artifact: Artifact; account: string | null; machine: string | null }[] = await db
        .select({ artifact: s.artifacts, account: s.versions.account, machine: s.versions.machine })
        .from(s.artifacts)
        .leftJoin(s.versions, and(
          eq(s.versions.artifactId, s.artifacts.id), eq(s.versions.number, s.artifacts.currentVersion),
        ))
        .where(and(...filterConditions(filter)))
        .orderBy(desc(s.artifacts.updatedAt), desc(s.artifacts.id))
        .limit(Math.max(0, Math.min(filter.limit, MAX_ROWS)));
      return rows.map((r): ArtifactListing => ({
        ...r.artifact, lastAuthor: { account: r.account ?? '', machine: r.machine ?? '' },
      }));
    },

    async listVersions(artifactId) {
      const rows: Version[] = await db.select().from(s.versions)
        .where(eq(s.versions.artifactId, artifactId)).orderBy(desc(s.versions.number)).limit(MAX_ROWS);
      return rows;
    },

    async listFiles(artifactId, version) {
      const rows: FileRow[] = [];
      for (;;) {
        const page: FileRow[] = await db.select().from(s.files)
          .where(and(eq(s.files.artifactId, artifactId), eq(s.files.version, version)))
          .orderBy(s.files.path).limit(MAX_ROWS).offset(rows.length);
        rows.push(...page);
        if (page.length < MAX_ROWS) return rows;
      }
    },
  };
}

function artifactWrites(db: DrizzleSqlite, atomic: Atomic): Pick<Artifacts, 'createVersion' | 'deleteArtifact'> {
  return {
    async createVersion(artifact, version, fileRows) {
      assertUniquePaths(fileRows);
      const upsert = db.insert(s.artifacts).values(artifact).onConflictDoUpdate({
        target: s.artifacts.id,
        set: {
          project: artifact.project, title: artifact.title, description: artifact.description,
          currentVersion: artifact.currentVersion, updatedAt: artifact.updatedAt,
        },
      });
      const fileInserts = chunk(fileRows, FILES_PER_INSERT).map((part) => db.insert(s.files).values(part));
      await mapConflict(
        () => atomic([upsert, db.insert(s.versions).values(version), ...fileInserts]),
        `Version ${version.number} of artifact "${artifact.id}" already exists.`,
        'versions',
      );
    },

    async deleteArtifact(id) {
      const hashes = await hashesOf(db, id);
      await atomic([
        db.delete(s.files).where(eq(s.files.artifactId, id)),
        db.delete(s.versions).where(eq(s.versions.artifactId, id)),
        db.delete(s.artifacts).where(eq(s.artifacts.id, id)),
      ]);
      const referenced = await stillReferenced(db, hashes);
      return hashes.filter((h) => !referenced.has(h));
    },
  };
}

function databaseStore(db: DrizzleSqlite): Databases {
  return {
    async getDatabase(project, name) {
      const rows: DatabaseRecord[] = await db.select().from(s.databases)
        .where(and(eq(s.databases.project, project), eq(s.databases.name, name))).limit(1);
      return rows[0] ?? null;
    },

    async listDatabases(project) {
      const rows: DatabaseRecord[] = await db.select().from(s.databases)
        .where(eq(s.databases.project, project)).orderBy(s.databases.name).limit(MAX_ROWS);
      return rows;
    },

    async createDatabase(d) {
      await mapConflict(
        async () => { await db.insert(s.databases).values(d); },
        `Database "${d.name}" already exists in project "${d.project}".`,
      );
    },

    async deleteDatabase(id) {
      await db.delete(s.databases).where(eq(s.databases.id, id));
    },
  };
}

function auditAndCodeStore(db: DrizzleSqlite): AuditAndCodes {
  return {
    async addAudit(e: AuditEntry) {
      await db.insert(s.audit).values(e);
    },

    async listAudit(limit) {
      const rows: AuditEntry[] = await db.select({
        at: s.audit.at, machine: s.audit.machine, account: s.audit.account,
        action: s.audit.action, target: s.audit.target, detail: s.audit.detail,
      }).from(s.audit).orderBy(desc(s.audit.at), desc(s.audit.id)).limit(Math.max(0, Math.min(limit, MAX_ROWS)));
      return rows;
    },

    async useCode(nonce, expiresAt) {
      const rows: { nonce: string }[] = await db.insert(s.usedCodes).values({ nonce, expiresAt })
        .onConflictDoNothing().returning({ nonce: s.usedCodes.nonce });
      return rows.length > 0;
    },
  };
}

export function createMetadataStore(db: DrizzleSqlite, atomic: Atomic): MetadataStore {
  return {
    ...projectStore(db),
    ...artifactReads(db),
    ...artifactWrites(db, atomic),
    ...databaseStore(db),
    ...auditAndCodeStore(db),
  };
}
