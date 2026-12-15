import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import { ConflictError } from './errors';
import * as s from './schema';
import type {
  Artifact, AuditEntry, DatabaseRecord, FileRow, MetadataStore, Project, ProjectSummary, Version,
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

function isUniqueViolation(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e instanceof Error && depth < 5; e = e.cause, depth++) {
    if (/UNIQUE constraint failed|PRIMARY KEY constraint failed|SQLITE_CONSTRAINT/i.test(e.message)) return true;
  }
  return false;
}

async function mapConflict<T>(run: () => Promise<T>, message: string): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError(message, { cause: err });
    throw err;
  }
}

export function createMetadataStore(db: DrizzleSqlite, atomic: Atomic): MetadataStore {
  async function hashesOf(artifactId: string): Promise<string[]> {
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

  async function stillReferenced(hashes: string[]): Promise<Set<string>> {
    const found = new Set<string>();
    for (const part of chunk(hashes, MAX_PARAMS)) {
      const rows: { hash: string }[] = await db
        .selectDistinct({ hash: s.files.hash }).from(s.files).where(inArray(s.files.hash, part));
      for (const r of rows) found.add(r.hash);
    }
    return found;
  }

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

    async getArtifact(id) {
      const rows: Artifact[] = await db.select().from(s.artifacts).where(eq(s.artifacts.id, id)).limit(1);
      return rows[0] ?? null;
    },

    async listArtifacts(project) {
      const query = db.select().from(s.artifacts);
      const rows: Artifact[] = await (project === undefined ? query : query.where(eq(s.artifacts.project, project)))
        .orderBy(desc(s.artifacts.updatedAt), desc(s.artifacts.id)).limit(MAX_ROWS);
      return rows;
    },

    async createVersion(artifact, version, fileRows) {
      const upsert = db.insert(s.artifacts).values(artifact).onConflictDoUpdate({
        target: s.artifacts.id,
        set: {
          project: artifact.project, title: artifact.title, description: artifact.description,
          currentVersion: artifact.currentVersion, updatedAt: artifact.updatedAt,
        },
      });
      const fileInserts = chunk(fileRows, FILES_PER_INSERT).map((part) => db.insert(s.files).values(part));
      const message = `Version ${version.number} of artifact "${artifact.id}" already exists.`;
      await mapConflict(
        () => atomic([upsert, db.insert(s.versions).values(version), ...fileInserts]),
        message,
      );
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

    async deleteArtifact(id) {
      const hashes = await hashesOf(id);
      await atomic([
        db.delete(s.files).where(eq(s.files.artifactId, id)),
        db.delete(s.versions).where(eq(s.versions.artifactId, id)),
        db.delete(s.artifacts).where(eq(s.artifacts.id, id)),
      ]);
      const referenced = await stillReferenced(hashes);
      return hashes.filter((h) => !referenced.has(h));
    },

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
