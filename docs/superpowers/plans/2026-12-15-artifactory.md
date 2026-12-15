# Artifactory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a self-hosted server where several Claude Code and Codex accounts publish artifacts and share SQL databases, grouped by project, behind Google login.

**Architecture:** One TypeScript package. Core logic depends on three interfaces (`MetadataStore`, `BlobStore`, `DatabaseEngine`), each with a Node and a Cloudflare implementation. Two Hono apps share the core: a management app (gallery, login, REST, MCP) and a content app (artifact pages and page database queries), served on separate origins.

**Tech Stack:** Node 22+, TypeScript, Hono, `@hono/node-server`, Drizzle ORM, better-sqlite3, Cloudflare Workers (D1, R2, SQLite Durable Objects), Wrangler, `@modelcontextprotocol/server` and `@modelcontextprotocol/hono` (SDK v2), `arctic` (Google OAuth), Zod, Vitest, `@cloudflare/vitest-pool-workers`.

**Spec:** `docs/superpowers/specs/2026-12-15-artifactory-design.md`. Read it before any task.

## Global Constraints

- Write each test first and watch it fail before implementing.
- All prose (README, UI copy, skill text, error messages, commit messages) follows the `writing-clearly-and-concisely` skill: active voice, positive form, concrete words, no filler.
- Commit messages use `<type>: <description>` with types feat, fix, refactor, docs, test, chore, perf, ci.
- No secret appears in the repository. The server fails at startup when a required config value is missing.
- No credential travels in a URL, except the 60-second single-use handoff code.
- Files stay under 400 lines and functions under 50. Return new objects; do not mutate inputs.
- REST responses use the envelope `{ "success": boolean, "data": T | null, "error": string | null }`.
- Shared code awaits every store call. Shared code uses Web APIs only (`crypto.subtle`, `fetch`, `Uint8Array`); Node built-ins appear only under `src/node/`.
- Limits: 100 bound parameters per statement, 100 KB per statement, 1,000 rows returned per statement, 10 MB per file, 50 MB per publish.
- Default CDN allowlist: `cdn.jsdelivr.net`, `unpkg.com`, `cdnjs.cloudflare.com`, `esm.sh`, `fonts.googleapis.com`, `fonts.gstatic.com`.
- Coverage on new code: 80% or higher.
- Ask Alaina before creating or deploying anything in her Cloudflare account.

## Review Focus

1. **Hostile file paths.** A publish with `../x`, `/abs`, `a\b`, an empty path, or a path over 512 characters is rejected, and nothing is stored. Test in Task 6.
2. **Redirect targets.** A `return` value of `//evil.example`, `https://evil.example`, or `/\evil` on any login or handoff route redirects to `/` instead. Test in Task 9.
3. **Hidden and stacked SQL.** `/* x */ PRAGMA user_version`, `-- x\nATTACH ...`, and `SELECT 1; DROP TABLE t` are rejected on both runtimes; `SELECT ';'` is accepted. Test in Task 4.
4. **Simultaneous publishes.** Two publishes with the same `base_version` produce one new version and one conflict, never two versions with the same number or a lost file. Tests in Tasks 2 and 6.
5. **Pages that are not well-formed HTML.** An `index.html` with no `<head>` or `<html>` still gets the injected script and is served; a non-HTML file is served untouched with `X-Content-Type-Options: nosniff`. Test in Task 10.

## File Structure

```
package.json, tsconfig.json, vitest.config.ts, vitest.workers.config.ts, wrangler.jsonc
migrations/0001_init.sql        metadata tables; applied by Node at startup and by `wrangler d1 migrations apply`
src/core/types.ts               domain types and the three interfaces
src/core/errors.ts              NotFoundError, ConflictError, ValidationError, AuthError
src/core/ids.ts                 newId, slugify, name and path validation
src/core/content-type.ts        extension to content type
src/core/sql-guard.ts           statement checks and limits
src/core/schema.ts              Drizzle schema for the metadata tables
src/core/metadata-store.ts      createMetadataStore, shared by both runtimes
src/core/artifacts.ts           publish, edit, read, list, versions, remove
src/core/databases.ts           dbCreate, dbList, dbDrop, dbQuery, dbSchema
src/core/service.ts             createService: joins artifacts.ts and databases.ts
src/node/metadata.ts            better-sqlite3 wiring and migration runner
src/node/blobs.ts               disk BlobStore
src/node/engine.ts              SQLite-file DatabaseEngine
src/node/server.ts              Node entry: two listeners
src/cloudflare/metadata.ts      D1 wiring
src/cloudflare/blobs.ts         R2 BlobStore
src/cloudflare/engine.ts        SharedDatabase Durable Object and its DatabaseEngine
src/cloudflare/worker.ts        Worker entry: routes by hostname
src/http/config.ts              loadConfig
src/http/tokens.ts              sign and verify
src/http/respond.ts             envelope helpers and error mapping
src/http/machine-auth.ts        bearer secret and account checks
src/http/session.ts             cookies, safeReturn, origin check
src/http/google.ts              GoogleClient built on arctic
src/http/login.ts               login, callback, mock, logout, handoff routes
src/http/api.ts                 REST routes
src/http/management.ts          createManagementApp
src/http/content.ts             createContentApp: pages, files, page queries
src/http/page-script.ts         the injected window.artifactory script
src/mcp/tools.ts                MCP tool definitions
src/ui/layout.tsx, pages.tsx, style.ts   gallery
plugins/skills/                 skill sources
plugins/claude-code/            plugin, .mcp.json, hook
plugins/codex/                  plugin, mcp.json
scripts/build-plugins.mjs       copies skills into both plugins
test/contract/                  suites run against both runtimes
test/node/, test/cloudflare/, test/core/, test/http/, test/mcp/, test/plugins/
```

---

### Task 1: Scaffold and config loader

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `src/core/errors.ts`, `src/http/config.ts`
- Test: `test/http/config.test.ts`

**Interfaces:**
- Produces:

```ts
// src/core/errors.ts — each extends Error and sets `name`
class NotFoundError; class ConflictError; class ValidationError; class AuthError;

// src/http/config.ts
type Config = {
  baseUrl: string; contentUrl: string;
  authMode: 'google' | 'mock';
  googleClientId?: string; googleClientSecret?: string;
  allowedEmails: string[];      // lowercased
  allowedAccounts: string[];    // lowercased
  sessionSecret: string;
  machines: { name: string; secret: string }[];
  cdnAllowlist: string[];
};
function loadConfig(env: Record<string, string | undefined>): Config;
```

- [ ] **Step 1: Initialize the repository.** Run `git init -b main`, then `git checkout -b build`. Create `package.json` (`"type": "module"`, `"engines": {"node": ">=22"}`) with scripts `test` (`vitest run`), `test:workers` (`vitest run --config vitest.workers.config.ts`), `test:all`, `typecheck` (`tsc --noEmit`), `dev` (`tsx watch src/node/server.ts`), `dev:worker` (`wrangler dev`), and `build:plugins`. Install the stack listed above plus `tsx` and `@vitest/coverage-v8`. Set `strict: true` and `jsx: "react-jsx"` with `jsxImportSource: "hono/jsx"` in `tsconfig.json`. `.gitignore` covers `node_modules`, `data/`, `.wrangler/`, `.dev.vars`, `.env`.

- [ ] **Step 2: Write the failing config tests.**

```ts
const good = {
  BASE_URL: 'http://localhost:8787', CONTENT_URL: 'http://127.0.0.1:8788',
  AUTH_MODE: 'mock', ALLOWED_EMAILS: 'A@x.com, b@x.com', ALLOWED_ACCOUNTS: 'a@x.com',
  SESSION_SECRET: 's'.repeat(32), MACHINE_SECRETS: 'laptop:abc:def,desk:xyz',
};
test('parses lists and machine secrets', () => {
  const c = loadConfig(good);
  expect(c.allowedEmails).toEqual(['a@x.com', 'b@x.com']);
  expect(c.machines).toEqual([{ name: 'laptop', secret: 'abc:def' }, { name: 'desk', secret: 'xyz' }]);
  expect(c.cdnAllowlist).toContain('cdn.jsdelivr.net');
});
test('names every missing value', () => {
  expect(() => loadConfig({})).toThrow(/BASE_URL.*CONTENT_URL.*ALLOWED_EMAILS/s);
});
test('rejects mock mode off localhost', () => {
  expect(() => loadConfig({ ...good, BASE_URL: 'https://a.example' })).toThrow(/mock/);
});
test('requires Google credentials in google mode', () => {
  expect(() => loadConfig({ ...good, AUTH_MODE: 'google' })).toThrow(/GOOGLE_CLIENT_ID/);
});
test('rejects a short session secret', () => {
  expect(() => loadConfig({ ...good, SESSION_SECRET: 'short' })).toThrow(/32/);
});
test('rejects equal origins', () => {
  expect(() => loadConfig({ ...good, CONTENT_URL: good.BASE_URL })).toThrow(/differ/);
});
```

- [ ] **Step 3: Run `npm test`.** Expected: FAIL, `loadConfig` not found.
- [ ] **Step 4: Implement `errors.ts` and `loadConfig`.** Split each machine entry on its first colon. Localhost means hostname `localhost` or `127.0.0.1`. `CDN_ALLOWLIST`, when set, replaces the default list.
- [ ] **Step 5: Run `npm test` and `npm run typecheck`.** Expected: PASS.
- [ ] **Step 6: Commit.** `chore: scaffold project and config loader`

---

### Task 2: Metadata store on Node

**Files:**
- Create: `src/core/types.ts`, `src/core/schema.ts`, `src/core/metadata-store.ts`, `src/node/metadata.ts`, `migrations/0001_init.sql`, `test/contract/metadata-store.ts`
- Test: `test/node/metadata.test.ts`

**Interfaces:**
- Produces:

```ts
// src/core/types.ts
type Actor = { account: string; machine: string; hostname?: string; directory?: string; artifactId?: string };
type Project = { slug: string; name: string; createdAt: string };
type ProjectSummary = Project & { artifactCount: number; databaseCount: number; updatedAt: string };
type Artifact = { id: string; project: string; title: string; description: string;
                  currentVersion: number; createdAt: string; updatedAt: string };
type Version = { artifactId: string; number: number; label: string | null; account: string; machine: string;
                 hostname: string | null; directory: string | null; createdAt: string };
type FileRow = { artifactId: string; version: number; path: string; contentType: string; size: number; hash: string };
type DatabaseRecord = { id: string; project: string; name: string; account: string; machine: string; createdAt: string };
type AuditEntry = { at: string; machine: string; account: string; action: string; target: string; detail: string | null };

interface MetadataStore {
  getProject(slug: string): Promise<Project | null>;
  listProjects(): Promise<ProjectSummary[]>;
  createProject(p: Project): Promise<void>;
  getArtifact(id: string): Promise<Artifact | null>;
  listArtifacts(project?: string): Promise<Artifact[]>;            // newest first
  // Writes the artifact row (insert or update), the version, and its files atomically.
  // Throws ConflictError when version.number already exists for the artifact.
  createVersion(artifact: Artifact, version: Version, files: FileRow[]): Promise<void>;
  listVersions(artifactId: string): Promise<Version[]>;            // newest first
  listFiles(artifactId: string, version: number): Promise<FileRow[]>;
  deleteArtifact(id: string): Promise<string[]>;                   // hashes no file references any more
  getDatabase(project: string, name: string): Promise<DatabaseRecord | null>;
  listDatabases(project: string): Promise<DatabaseRecord[]>;
  createDatabase(d: DatabaseRecord): Promise<void>;                // ConflictError on duplicate name
  deleteDatabase(id: string): Promise<void>;
  addAudit(e: AuditEntry): Promise<void>;
  listAudit(limit: number): Promise<AuditEntry[]>;                 // newest first
  useCode(nonce: string, expiresAt: string): Promise<boolean>;     // false when the nonce was used before
}

// src/core/metadata-store.ts
// `atomic` runs a list of Drizzle queries as one unit: a transaction on Node, db.batch on D1.
function createMetadataStore(db: DrizzleSqlite, atomic: (queries: RunnableQuery[]) => Promise<void>): MetadataStore;

// src/node/metadata.ts
function openNodeMetadata(file: string, migrationsDir: string): MetadataStore;   // ':memory:' allowed

// test/contract/metadata-store.ts
function describeMetadataStore(name: string, make: () => Promise<MetadataStore>): void;
```

Timestamps are ISO 8601 strings. Times also appear as ISO strings in every later task.

- [ ] **Step 1: Write `migrations/0001_init.sql`** with tables `projects`, `artifacts`, `versions` (primary key `artifact_id, number`), `files` (primary key `artifact_id, version, path`; index on `hash`), `databases` (unique `project, name`), `audit`, and `used_codes` (primary key `nonce`). The `versions` primary key is what turns a simultaneous publish into a conflict.

- [ ] **Step 2: Write the contract suite.** Cases, each against a fresh store:

```ts
test('createVersion stores artifact, version, and files', ...);   // getArtifact, listVersions, listFiles return them
test('createVersion rejects a duplicate version number', async () => {
  await store.createVersion(a1, v1, files);
  await expect(store.createVersion(a1, v1, files)).rejects.toBeInstanceOf(ConflictError);
  expect(await store.listVersions(a1.id)).toHaveLength(1);
});
test('a failed createVersion writes nothing', ...);               // files of the rejected call are absent
test('deleteArtifact returns only unreferenced hashes', ...);     // hash shared with another artifact is not returned
test('listProjects counts artifacts and databases', ...);
test('createDatabase rejects a duplicate name in one project', ...);
test('useCode returns true once, then false', ...);
test('listAudit returns newest first, capped by limit', ...);
```

- [ ] **Step 3: Write `test/node/metadata.test.ts`:** `describeMetadataStore('node', async () => openNodeMetadata(':memory:', 'migrations'))`.
- [ ] **Step 4: Run `npm test`.** Expected: FAIL, modules not found.
- [ ] **Step 5: Implement.** `schema.ts` mirrors the SQL file. `openNodeMetadata` applies migration files in name order, tracking progress in `PRAGMA user_version`, and passes an `atomic` built on `db.transaction`. Map a SQLite unique-constraint error to `ConflictError`.
- [ ] **Step 6: Run `npm test`.** Expected: PASS.
- [ ] **Step 7: Commit.** `feat: add metadata store with Node adapter`

---

### Task 3: Blob store on Node

**Files:**
- Create: `src/node/blobs.ts`, `test/contract/blob-store.ts`; modify `src/core/types.ts`
- Test: `test/node/blobs.test.ts`

**Interfaces:**
- Produces:

```ts
interface BlobStore {
  put(hash: string, bytes: Uint8Array): Promise<void>;   // idempotent
  get(hash: string): Promise<Uint8Array | null>;
  delete(hash: string): Promise<void>;                   // no error when absent
}
function openNodeBlobs(dir: string): BlobStore;
function describeBlobStore(name: string, make: () => Promise<BlobStore>): void;
```

- [ ] **Step 1: Write the contract suite:** round-trips bytes including a zero byte; `get` of an unknown hash returns `null`; `put` twice succeeds; `delete` then `get` returns `null`; `delete` of an unknown hash resolves.
- [ ] **Step 2: Write `test/node/blobs.test.ts`** using a temporary directory. Add: `put` rejects a hash that is not 64 hex characters (this keeps a hash from escaping the directory).
- [ ] **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement.** Store each blob at `<dir>/<first two hex chars>/<hash>`. Write to a temporary name, then rename.
- [ ] **Step 5: Run.** Expected: PASS.
- [ ] **Step 6: Commit.** `feat: add blob store with Node adapter`

---

### Task 4: SQL guard and database engine on Node

**Files:**
- Create: `src/core/sql-guard.ts`, `src/node/engine.ts`, `test/contract/database-engine.ts`; modify `src/core/types.ts`
- Test: `test/core/sql-guard.test.ts`, `test/node/engine.test.ts`

**Interfaces:**
- Produces:

```ts
type Statement = { sql: string; params?: unknown[] };
type StatementResult = { columns: string[]; rows: unknown[][]; rowsWritten: number; truncated: boolean };
type TableSchema = { name: string;
  columns: { name: string; type: string; notNull: boolean; primaryKey: boolean }[];
  indexes: { name: string; unique: boolean; columns: string[] }[] };

interface DatabaseEngine {
  create(id: string): Promise<void>;
  drop(id: string): Promise<void>;
  exec(id: string, statements: Statement[]): Promise<StatementResult[]>;   // one transaction
  schema(id: string): Promise<TableSchema[]>;
}

// src/core/sql-guard.ts
const MAX_PARAMS = 100, MAX_SQL_BYTES = 100_000, MAX_ROWS = 1000;
function checkStatements(statements: Statement[]): void;   // throws ValidationError
function openNodeEngine(dir: string): DatabaseEngine;
function describeDatabaseEngine(name: string, make: () => Promise<DatabaseEngine>): void;
```

- [ ] **Step 1: Write the guard tests.**

```ts
const bad = (sql: string, params?: unknown[]) =>
  expect(() => checkStatements([{ sql, params }])).toThrow(ValidationError);
const ok = (sql: string) => expect(() => checkStatements([{ sql }])).not.toThrow();

test('rejects transaction control and PRAGMA', () => {
  for (const k of ['BEGIN', 'begin immediate', 'COMMIT', 'ROLLBACK', 'SAVEPOINT s', 'ATTACH DATABASE x AS y',
                   'DETACH y', 'PRAGMA user_version']) bad(k);
});
test('sees through leading comments and whitespace', () => {
  bad('/* x */ PRAGMA user_version'); bad('-- x\nATTACH DATABASE x AS y'); bad('  \n\tBEGIN');
});
test('rejects stacked statements', () => { bad('SELECT 1; DROP TABLE t'); });
test('accepts semicolons in strings, comments, and at the end', () => {
  ok("SELECT ';'"); ok('SELECT 1;'); ok('SELECT 1 -- ; x'); ok('SELECT "a;b" FROM t');
});
test('accepts a trigger body', () => {
  ok('CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE t SET n = 1; END');
});
test('enforces limits', () => {
  bad('SELECT 1', Array(101).fill(0)); bad('SELECT ' + 'x'.repeat(100_001)); bad('');
});
test('rejects an empty list', () => { expect(() => checkStatements([])).toThrow(ValidationError); });
```

- [ ] **Step 2: Write the engine contract suite.**

```ts
test('exec returns columns, rows, and rowsWritten', async () => {
  await e.create('d1');
  const [c, i, s] = await e.exec('d1', [
    { sql: 'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT NOT NULL)' },
    { sql: 'INSERT INTO t (name) VALUES (?), (?)', params: ['a', 'b'] },
    { sql: 'SELECT id, name FROM t ORDER BY id' },
  ]);
  expect(i.rowsWritten).toBe(2);
  expect(s).toMatchObject({ columns: ['id', 'name'], rows: [[1, 'a'], [2, 'b']], truncated: false });
});
test('a failing statement rolls back the whole list', ...);      // row inserted before the bad statement is absent
test('truncates at 1000 rows and sets the flag', ...);           // insert 1001 rows; rows.length === 1000, truncated true
test('schema lists tables, columns, and indexes, hiding internal tables', ...);  // no name starting with sqlite_, __cf_, or __miniflare_
test('databases are isolated', ...);                             // table in d1 is absent from d2
test('drop removes the data; exec on a dropped id throws NotFoundError', ...);
test('exec on an unknown id throws NotFoundError', ...);
test('a SQL error surfaces as ValidationError with the SQLite message', ...);
```

- [ ] **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement the guard.** Scan the SQL once, skipping `'…'`, `"…"`, `` `…` ``, `[…]`, `--` comments, and `/* */` comments. The first word outside comments is the keyword. A semicolon outside strings and comments, followed by anything but whitespace and comments, means a stacked statement. Exception: after `CREATE TRIGGER`, semicolons are allowed up to the final `END`.
- [ ] **Step 5: Implement the Node engine.** One file per id at `<dir>/<id>.sqlite`; the id must match `^[a-z0-9]+$`. `exec` calls `checkStatements`, then runs the list in one better-sqlite3 transaction, reading with `raw(true)` and iterating so it stops at row 1,001. `schema` reads `sqlite_master`, `pragma_table_info`, and `pragma_index_list`.
- [ ] **Step 6: Run.** Expected: PASS.
- [ ] **Step 7: Commit.** `feat: add SQL guard and Node database engine`

---

### Task 5: Cloudflare adapters

**Files:**
- Create: `wrangler.jsonc`, `vitest.workers.config.ts`, `src/cloudflare/metadata.ts`, `src/cloudflare/blobs.ts`, `src/cloudflare/engine.ts`
- Test: `test/cloudflare/metadata.test.ts`, `test/cloudflare/blobs.test.ts`, `test/cloudflare/engine.test.ts`

**Interfaces:**
- Consumes: the three contract suites and `createMetadataStore`.
- Produces:

```ts
type Env = { DB: D1Database; BLOBS: R2Bucket; SHARED_DB: DurableObjectNamespace<SharedDatabase>; /* plus config vars */ };
function openD1Metadata(db: D1Database): MetadataStore;
function openR2Blobs(bucket: R2Bucket): BlobStore;
class SharedDatabase extends DurableObject {            // one instance per shared database
  init(): void; destroy(): Promise<void>;
  exec(statements: Statement[]): StatementResult[]; schema(): TableSchema[];
}
function openDurableEngine(ns: DurableObjectNamespace<SharedDatabase>): DatabaseEngine;
```

- [ ] **Step 1: Write `wrangler.jsonc`** with bindings `DB` (D1, `migrations_dir: "migrations"`), `BLOBS` (R2), `SHARED_DB` (Durable Object class `SharedDatabase`), and a migration with `new_sqlite_classes: ["SharedDatabase"]`. Set `main` to `src/cloudflare/worker.ts`; until Task 13, that file exports only `SharedDatabase` and a fetch handler returning 404.
- [ ] **Step 2: Write `vitest.workers.config.ts`** using `@cloudflare/vitest-pool-workers`, including only `test/cloudflare/**`, and applying `migrations/` to the test D1 database in a setup file. Read the pool's current docs first; its config API changes between major versions.
- [ ] **Step 3: Write the three test files,** each calling its contract suite with the Cloudflare implementation and bindings from `cloudflare:test`.
- [ ] **Step 4: Run `npm run test:workers`.** Expected: FAIL.
- [ ] **Step 5: Implement.** `openD1Metadata` passes an `atomic` built on `db.batch`. `SharedDatabase.exec` calls `checkStatements`, then runs the list inside `ctx.storage.transactionSync`. `init` records a marker row in a table named `__artifactory_meta`; `exec` and `schema` throw `NotFoundError` when the marker is absent, and `schema` hides that table. `destroy` calls `ctx.storage.deleteAll()`. `openDurableEngine` addresses objects with `idFromName(id)`.
- [ ] **Step 6: Run `npm run test:workers`.** Expected: PASS, with the same contract cases as Node.
- [ ] **Step 7: Confirm introspection on a deployed object.** Ask Alaina before deploying. Deploy a throwaway worker that creates a table in a Durable Object and reads `sqlite_master` and `pragma_table_info`, confirm both return rows, then delete the worker. If either fails, stop and report: the spec's schema section must change.
- [ ] **Step 8: Commit.** `feat: add Cloudflare adapters for metadata, blobs, and databases`

---

### Task 6: Artifact service

**Files:**
- Create: `src/core/ids.ts`, `src/core/content-type.ts`, `src/core/artifacts.ts`, `src/core/service.ts`
- Test: `test/core/ids.test.ts`, `test/core/artifacts.test.ts`

**Interfaces:**
- Consumes: `MetadataStore`, `BlobStore`.
- Produces:

```ts
// src/core/ids.ts
function newId(): string;                       // 12 random characters from a-z0-9
function slugify(name: string): string;         // lowercase; runs of other characters become '-'; trimmed of '-'
function checkProjectSlug(s: string): void;     // ^[a-z0-9][a-z0-9-]{0,62}$
function checkDatabaseName(s: string): void;    // ^[a-z][a-z0-9_]{0,62}$
function checkFilePath(p: string): void;        // relative, '/' separators, no '..' or empty segment, 1 to 512 chars
function contentTypeFor(path: string): string;  // src/core/content-type.ts; default application/octet-stream

// src/core/service.ts
type ServiceDeps = { meta: MetadataStore; blobs: BlobStore; engine: DatabaseEngine;
                     now: () => Date; newId: () => string; contentUrl: string };
type FileInput = { path: string; content: Uint8Array | null; contentType?: string };
type ArtifactView = Artifact & { url: string; files: { path: string; contentType: string; size: number }[];
                                 lastAuthor: { account: string; machine: string } };
type PublishInput = { artifactId?: string; project: string; createProject?: boolean; title?: string;
                      description?: string; label?: string; baseVersion?: number; force?: boolean; files: FileInput[] };
type EditInput = { artifactId: string; path: string; edits: { oldStr: string; newStr: string }[];
                   baseVersion: number; force?: boolean; label?: string };

interface Service {
  publish(actor: Actor, input: PublishInput): Promise<ArtifactView>;
  edit(actor: Actor, input: EditInput): Promise<ArtifactView>;
  read(artifactId: string, opts?: { version?: number; paths?: string[] }): Promise<ArtifactView & { contents: Record<string, string> }>;
  file(artifactId: string, version: number | undefined, path: string): Promise<{ bytes: Uint8Array; contentType: string } | null>;
  list(project?: string): Promise<ArtifactView[]>;
  versions(artifactId: string): Promise<Version[]>;
  remove(actor: Actor, artifactId: string): Promise<void>;
  projects(): Promise<ProjectSummary[]>;
  // database methods arrive in Task 7
}
function createService(deps: ServiceDeps): Service;
```

`url` is `${contentUrl}/a/${id}/`.

- [ ] **Step 1: Write `ids.test.ts`.** `slugify('My Project_v2!')` is `'my-project-v2'`. `checkFilePath` rejects `'../x'`, `'/abs'`, `'a\\b'`, `''`, `'a//b'`, `'a/../b'`, and a 513-character path; it accepts `'index.html'` and `'img/a.png'`.

- [ ] **Step 2: Write `artifacts.test.ts`** against the Node adapters in memory, with a fixed clock.

```ts
test('first publish creates version 1 and returns the content URL', async () => {
  const a = await svc.publish(actor, { project: 'p', createProject: true, title: 'T', files: [html('index.html', '<h1>a</h1>')] });
  expect(a.currentVersion).toBe(1);
  expect(a.url).toBe(`http://content.test/a/${a.id}/`);
});
test('an unknown project fails and lists existing projects', ...);   // ValidationError; message names each slug and create_project
test('a new artifact needs a title and an index.html', ...);
test('republish carries unnamed files, replaces named ones, and removes null content', ...);
test('unchanged files reuse the blob', ...);                         // same hash in v1 and v2
test('a stale baseVersion conflicts and names the current version and author', async () => {
  await expect(svc.publish(other, { artifactId: a.id, project: 'p', baseVersion: 1, files: [...] }))
    .rejects.toThrow(/version 2.*a@x\.com/);
});
test('an update without baseVersion fails unless force is set', ...);
test('two publishes with the same baseVersion yield one version and one conflict', async () => {
  const r = await Promise.allSettled([pub(1), pub(1)]);
  expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(1);
  expect(await svc.versions(a.id)).toHaveLength(2);
});
test('hostile paths are rejected and nothing is stored', ...);       // each path from Review Focus 1; versions unchanged
test('a file over 10 MB or a publish over 50 MB is rejected', ...);
test('edit applies replacements in order and publishes', ...);
test('edit fails when oldStr occurs zero times or twice, and publishes nothing', ...);
test('edit rejects a file that is not valid UTF-8', ...);
test('read returns requested file text and an older version on request', ...);
test('remove deletes rows and unreferenced blobs, keeping shared blobs', ...);
test('each write adds an audit entry with account, machine, action, and target', ...);
test('versions record hostname and directory from the actor', ...);
```

- [ ] **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement.** Hash with `crypto.subtle.digest('SHA-256', …)`. Put blobs before calling `createVersion`; a blob orphaned by a conflict is harmless. Audit actions: `artifact.publish`, `artifact.edit`, `artifact.delete`, `project.create`.
- [ ] **Step 5: Run.** Expected: PASS.
- [ ] **Step 6: Commit.** `feat: add artifact publishing, editing, and versions`

---

### Task 7: Database service

**Files:**
- Create: `src/core/databases.ts`; modify `src/core/service.ts`
- Test: `test/core/databases.test.ts`

**Interfaces:**
- Produces, added to `Service`:

```ts
dbCreate(actor: Actor, project: string, name: string): Promise<DatabaseRecord>;
dbList(project: string): Promise<DatabaseRecord[]>;
dbDrop(actor: Actor, project: string, name: string): Promise<void>;
dbQuery(actor: Actor, project: string, name: string, statements: Statement[]): Promise<StatementResult[]>;
dbSchema(project: string, name: string): Promise<TableSchema[]>;
```

- [ ] **Step 1: Write the tests.**

```ts
test('create, query, and schema work through the service', ...);
test('create fails for an unknown project and for a duplicate name', ...);   // NotFoundError, ConflictError
test('create rejects an invalid name', ...);                                 // 'Bad Name', '1x', ''
test('query on an unknown database throws NotFoundError', ...);
test('a query that writes is audited with SQL truncated to 500 characters', async () => {
  await svc.dbQuery(actor, 'p', 'd', [{ sql: `INSERT INTO t (name) VALUES ('${'x'.repeat(600)}')` }]);
  const [e] = await meta.listAudit(1);
  expect(e.action).toBe('database.write'); expect(e.detail).toHaveLength(500);
});
test('a query that only reads is not audited', ...);
test('a page actor is audited with its artifact id in the target', ...);     // target 'p/d via <artifactId>'
test('drop removes the record and the data, and is audited', ...);
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** The engine id is `newId()`, so a database recreated under an old name starts empty. A list counts as a write when any result has `rowsWritten > 0`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: add shared database service`

---

### Task 8: Tokens, machine auth, and REST API

**Files:**
- Create: `src/http/tokens.ts`, `src/http/respond.ts`, `src/http/machine-auth.ts`, `src/http/api.ts`, `src/http/management.ts`, `test/http/helpers.ts`
- Test: `test/http/tokens.test.ts`, `test/http/api.test.ts`

**Interfaces:**
- Consumes: `Service`, `Config`.
- Produces:

```ts
// src/http/tokens.ts — HMAC-SHA256 over purpose, payload, and expiry; base64url
type Purpose = 'session' | 'content' | 'handoff' | 'oauth';
function sign(secret: string, purpose: Purpose, payload: object, ttlSeconds: number, now: Date): Promise<string>;
function verify<T>(secret: string, purpose: Purpose, token: string, now: Date): Promise<T | null>;

// src/http/machine-auth.ts
function machineFor(config: Config, authorization: string | undefined): Promise<string>;   // machine name; AuthError otherwise
function actorFor(config: Config, machine: string, account: string | undefined,
                  hostname?: string, directory?: string): Actor;                            // AuthError when unlisted

// src/http/management.ts
type AppDeps = { service: Service; meta: MetadataStore; config: Config; now: () => Date; google?: GoogleClient };
function createManagementApp(deps: AppDeps): Hono;

// test/http/helpers.ts
function testDeps(overrides?: Partial<Config>): Promise<AppDeps>;   // in-memory Node adapters, mock mode
```

REST routes, all under `/api`, all requiring the bearer secret and an `X-Artifactory-Account` header. `X-Artifactory-Hostname` and `X-Artifactory-Directory` are optional.

| Method and path | Calls |
|---|---|
| `POST /api/artifacts` | `publish`; JSON body with `files: [{ path, content, encoding }]` |
| `POST /api/artifacts/upload` | `publish`; multipart: one `meta` JSON field, then one part per file, named by path |
| `POST /api/artifacts/:id/edit` | `edit` |
| `GET /api/artifacts?project=` | `list` |
| `GET /api/artifacts/:id?version=&paths=a,b` | `read` |
| `GET /api/artifacts/:id/versions` | `versions` |
| `DELETE /api/artifacts/:id` | `remove` |
| `GET /api/projects` | `projects` |
| `GET`, `POST /api/projects/:project/databases` | `dbList`, `dbCreate` |
| `DELETE /api/projects/:project/databases/:name` | `dbDrop` |
| `POST /api/projects/:project/databases/:name/query` | `dbQuery`; body `{ statements }` |
| `GET /api/projects/:project/databases/:name/schema` | `dbSchema` |

Errors map to status codes: `ValidationError` 400, `AuthError` 401 (403 for an unlisted account), `NotFoundError` 404, `ConflictError` 409, anything else 500 with the message `Internal error` and the detail logged.

- [ ] **Step 1: Write `tokens.test.ts`:** a token verifies with the same secret and purpose; it fails with another purpose, another secret, one changed character, or after its expiry.
- [ ] **Step 2: Write `api.test.ts`.**

```ts
test('rejects a request with no bearer secret', ...);            // 401, envelope success false
test('rejects a wrong secret', ...);                             // 401
test('rejects a missing account header', ...);                   // 401
test('rejects an account not in ALLOWED_ACCOUNTS', ...);         // 403
test('publishes and reads back through JSON', ...);              // 200; data.url set; version author is header account and machine name
test('decodes base64 file content', ...);
test('publishes a binary file through multipart upload', ...);
test('a stale base_version returns 409 naming the current version', ...);
test('creates a database, writes, queries, and reads the schema', ...);
test('an unknown artifact returns 404', ...);
test('an unexpected error returns 500 without internals', ...);  // body has 'Internal error', not the thrown text
test('every response carries nosniff and Cross-Origin-Resource-Policy: same-origin, and no CORS header', ...);
```

- [ ] **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement.** `machineFor` compares SHA-256 digests of the presented and stored secrets byte by byte, without leaving the loop early. Validate request bodies with Zod. JSON field names are snake_case (`artifact_id`, `base_version`, `create_project`); convert at the route.
- [ ] **Step 5: Run.** Expected: PASS.
- [ ] **Step 6: Commit.** `feat: add REST API with machine authentication`

---

### Task 9: Login, sessions, and handoff

**Files:**
- Create: `src/http/session.ts`, `src/http/google.ts`, `src/http/login.ts`; modify `src/http/management.ts`
- Test: `test/http/login.test.ts`, `test/http/google.test.ts`

**Interfaces:**
- Produces:

```ts
// src/http/session.ts
const SESSION_COOKIE = 'artifactory_session', CONTENT_COOKIE = 'artifactory_content', OAUTH_COOKIE = 'artifactory_oauth';
function safeReturn(value: string | undefined): string;                    // a path starting with one '/', else '/'
function requireSession(deps: AppDeps): MiddlewareHandler;                 // sets c.var.email, or redirects to /auth/login?return=…
function requireSameOrigin(origin: string): MiddlewareHandler;             // for POST: Origin header must equal `origin`, else 403
function setCookie(c: Context, name: string, token: string, maxAgeSeconds: number): void;
// host-only, HttpOnly, SameSite=Lax, Path=/, Secure unless the origin is localhost or 127.0.0.1

// src/http/google.ts
interface GoogleClient {
  authUrl(state: string, codeVerifier: string): URL;
  exchange(code: string, codeVerifier: string): Promise<{ email: string; emailVerified: boolean }>;
}
function createGoogleClient(config: Config): GoogleClient;   // arctic; redirect URI `${baseUrl}/auth/callback`; scopes openid, email
```

Management routes:

| Route | Behavior |
|---|---|
| `GET /auth/login?return=` | Mock mode: a form listing the allowlisted emails. Google mode: sets the `oauth` cookie (state, verifier, return; 10 minutes) and redirects to Google. |
| `POST /auth/mock` | Mock mode only (404 otherwise). Logs in as the posted email if allowlisted. |
| `GET /auth/callback` | Checks state against the cookie, exchanges the code, requires `emailVerified` and an allowlisted email, sets the session cookie (7 days), redirects to `safeReturn`. A refused login returns 403 with the text `This Google account is not allowed.` |
| `POST /auth/logout` | Clears the session cookie and redirects to `${contentUrl}/auth/clear`. |
| `GET /auth/handoff?return=` | Requires a session. Signs a `handoff` token (email, nonce; 60 seconds) and redirects to `${contentUrl}/auth/accept?code=…&return=…`. |

- [ ] **Step 1: Write `login.test.ts`** with a fake `GoogleClient`.

```ts
test('an unauthenticated gallery request redirects to login with a return path', ...);
test('mock login sets a session cookie for an allowlisted email', ...);     // HttpOnly; SameSite=Lax; no Domain attribute
test('mock login refuses an email off the allowlist', ...);                 // 403
test('mock routes return 404 in google mode', ...);
test('callback rejects a state that differs from the cookie', ...);         // 400
test('callback refuses an unverified email and an email off the allowlist', ...);   // 403
test('callback sets the session and redirects to the return path', ...);
test.each(['//evil.example', 'https://evil.example', '/\\evil', 'evil'])(
  'return %s redirects to /', ...);                                         // login, callback, and handoff
test('handoff without a session redirects to login', ...);
test('handoff redirects to the content origin with a code', ...);
test('a tampered or expired session cookie is treated as logged out', ...);
test('a content cookie presented as a session cookie is rejected', ...);
test('POST with a foreign or missing Origin returns 403', ...);
test('cookies are Secure on an https origin and not on localhost', ...);
```

- [ ] **Step 2: Write `google.test.ts`.** Stub global `fetch` to answer Google's token endpoint with an ID token whose claims are `email: 'a@x.com', email_verified: true`; assert `exchange` returns `{ email: 'a@x.com', emailVerified: true }`, and that `authUrl` carries the client id, the redirect URI, and a PKCE challenge.
- [ ] **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement.** The ID token comes straight from Google's token endpoint over TLS, so decode its claims without a separate signature check, as OpenID Connect permits for that case.
- [ ] **Step 5: Run.** Expected: PASS.
- [ ] **Step 6: Commit.** `feat: add Google and mock login with session cookies`

---

### Task 10: Content origin

**Files:**
- Create: `src/http/content.ts`, `src/http/page-script.ts`
- Test: `test/http/content.test.ts`

**Interfaces:**
- Consumes: `AppDeps`, `verify`, `safeReturn`, `Service.file`, `Service.dbQuery`, `Service.dbSchema`, `MetadataStore.useCode`.
- Produces:

```ts
function createContentApp(deps: AppDeps): Hono;
function pageScript(project: string, artifactId: string): string;   // defines window.artifactory
function contentPolicy(cdnAllowlist: string[]): string;
```

Routes:

| Route | Behavior |
|---|---|
| `GET /auth/accept?code=&return=` | Verifies the handoff code, calls `useCode` with its nonce, sets the content cookie (7 days), redirects to `safeReturn`. A bad or reused code returns 403. |
| `GET /auth/clear` | Clears the content cookie and redirects to `${baseUrl}/auth/login`. |
| `GET /a/:id/` and `/a/:id/v/:n/` | Serves `index.html` with the script injected. |
| `GET /a/:id/<path>` and `/a/:id/v/:n/<path>` | Serves the file. |
| `POST /p/:project/db/:name/query` | Body `{ sql, params, artifact_id }`. Runs one statement. Actor: account is the viewer's email, machine is `page`. |
| `GET /p/:project/db/:name/schema` | Returns the schema. |

A GET without a valid content cookie redirects to `${baseUrl}/auth/handoff?return=<path and query>`. Any other method without one returns 401. `/a/:id` without the trailing slash redirects to add it, so relative links resolve.

The policy, with `C` standing for the allowlist as `https://host` entries:

```
default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' C; style-src 'self' 'unsafe-inline' C;
font-src 'self' data: C; img-src 'self' data: blob: C; connect-src 'self'; form-action 'self';
base-uri 'self'; frame-ancestors 'none'
```

`window.artifactory.query(database, sql, params)` resolves to `{ columns, rows, rowsWritten }` and rejects with the server's error message. `window.artifactory.schema(database)` resolves to the table list.

- [ ] **Step 1: Write the tests.**

```ts
test('a page request without a cookie redirects to handoff with its path', ...);
test('accept sets the content cookie and redirects to the page', ...);
test('a handoff code works once', ...);                               // second use 403
test('an expired or tampered code returns 403', ...);
test('a session cookie presented as a content cookie is rejected', ...);
test('serves index.html with the script, the policy, nosniff, and Referrer-Policy: no-referrer', ...);
test('the policy lists each CDN host and limits connect-src to self', ...);
test('injects into a page with no head or html element', async () => {
  // index.html is '<h1>hi</h1>'; the response still contains 'window.artifactory' and '<h1>hi</h1>'
});
test('serves a non-HTML file byte for byte with its content type', ...);
test('serves a named file from an older version', ...);
test('an unknown artifact or path returns 404', ...);
test('a page query writes and reads, audited under the viewer email and artifact id', ...);
test('a query POST without a cookie returns 401', ...);
test('a query POST with a foreign Origin returns 403', ...);
test('management routes do not exist here', ...);                     // GET /api/projects, POST /mcp, GET / return 404
test('the script escapes its project and artifact id', ...);          // a project named `"</script>` cannot break out
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Inject the `<script>` element after the opening `<head>` tag when one exists, otherwise at the start of the document. Embed the two ids with `JSON.stringify` and escape `<`. Inject only into `index.html`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: serve artifact pages and page queries on the content origin`

---

### Task 11: Gallery

**Files:**
- Create: `src/ui/layout.tsx`, `src/ui/pages.tsx`, `src/ui/style.ts`; modify `src/http/management.ts`
- Test: `test/http/gallery.test.ts`

**Interfaces:**
- Consumes: `requireSession`, `requireSameOrigin`, `Service`.

Routes, all behind `requireSession`:

| Route | Shows |
|---|---|
| `GET /` | Projects: name, artifact count, database count, last update. Empty state: `No projects yet. Publish an artifact to create one.` |
| `GET /projects/:slug` | The project's artifacts (title, version, `machine / account`, time) and databases (name, table count). |
| `GET /artifacts/:id` | Versions with label, `machine / account`, time, and an Open link to the content URL; a Delete button. |
| `GET /projects/:slug/databases/:name` | Tables with columns, types, and row counts. |
| `POST /artifacts/:id/delete` | Deletes, audited under the viewer's email with machine `browser`, then redirects to the project. |

The layout follows the sketch in the spec's Gallery section.

- [ ] **Step 1: Write the tests.**

```ts
test('every gallery route redirects to login without a session', ...);
test('the project list shows counts', ...);
test('titles, labels, and names are escaped', ...);      // a title '<script>x</script>' appears as text, not markup
test('the artifact page links each version to the content origin', ...);
test('the database page shows columns and row counts', ...);
test('delete requires POST with the management Origin, then removes the artifact', ...);
test('an unknown project or artifact returns 404', ...);
test('the empty state reads as specified', ...);
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** with Hono JSX and one inline stylesheet. No client JavaScript beyond a `confirm()` on Delete.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: add gallery`

---

### Task 12: MCP server

**Files:**
- Create: `src/mcp/tools.ts`; modify `src/http/management.ts`
- Test: `test/mcp/mcp.test.ts`

**Interfaces:**
- Consumes: `Service`, `machineFor`, `actorFor`.
- Produces: `function mountMcp(app: Hono, deps: AppDeps): void`, serving `/mcp`.

Tools and arguments (snake_case). Every tool requires `account`. Writing tools accept `hostname` and `directory`.

| Tool | Arguments |
|---|---|
| `artifact_publish` | `project`, `create_project?`, `artifact_id?`, `title?`, `description?`, `label?`, `base_version?`, `force?`, `files: [{ path, content: string \| null, encoding?: 'utf8' \| 'base64' }]` |
| `artifact_edit` | `artifact_id`, `path`, `edits: [{ old_str, new_str }]`, `base_version`, `force?`, `label?` |
| `artifact_read` | `artifact_id`, `version?`, `paths?` |
| `artifact_list` | `project?` |
| `artifact_versions` | `artifact_id` |
| `artifact_delete` | `artifact_id` |
| `project_list` | none |
| `database_create`, `database_drop` | `project`, `name` |
| `database_list` | `project` |
| `database_query` | `project`, `name`, `statements: [{ sql, params? }]` |
| `database_schema` | `project`, `name` |

Results are JSON text. An error from the service returns a tool result with `isError: true` and the error message, so the agent can act on it.

- [ ] **Step 1: Read the SDK v2 docs** at `https://ts.sdk.modelcontextprotocol.io/v2/serving/hono.md` and `.../http.md`. Use `createMcpHandler` in stateless mode. Fall back to `WebStandardStreamableHTTPServerTransport` only if `createMcpHandler` cannot run on both runtimes.
- [ ] **Step 2: Write the test.** Drive the management app with the SDK's client, passing a `fetch` that calls `app.request`, so no port is opened.

```ts
test('lists the twelve tools', ...);
test('rejects a connection without the bearer secret', ...);          // 401
test('publish, edit, read round trip', ...);                          // read returns the edited text; version 2
test('a stale base_version returns isError naming the current version', ...);
test('an unlisted account returns isError', ...);
test('publish without account fails validation', ...);
test('database create, query, schema round trip', ...);
test('publish to an unknown project returns isError listing projects', ...);
test('results include the content URL', ...);
```

- [ ] **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement.** Each tool description states what the tool does and when to use it, in one or two plain sentences.
- [ ] **Step 5: Run.** Expected: PASS.
- [ ] **Step 6: Commit.** `feat: add MCP server`

---

### Task 13: Entry points

**Files:**
- Create: `src/node/server.ts`, `.env.example`, `.dev.vars.example`; modify `src/cloudflare/worker.ts`, `wrangler.jsonc`
- Test: `test/node/server.test.ts`, `test/cloudflare/worker.test.ts`

**Interfaces:**
- Produces:

```ts
// src/node/server.ts
function startNode(env: Record<string, string | undefined>): Promise<{ close(): Promise<void>; ports: { management: number; content: number } }>;
```

Node reads `DATA_DIR` (required), `HOST` (default `127.0.0.1`), `PORT` (default 8787), and `CONTENT_PORT` (default 8788). Under `DATA_DIR` it keeps `metadata.sqlite`, `blobs/`, and `databases/`. The management app listens on `PORT`, the content app on `CONTENT_PORT`.

The Worker builds both apps once per isolate and routes by hostname: a request whose hostname (without port) equals the hostname of `CONTENT_URL` goes to the content app; any other goes to the management app. For `wrangler dev`, set `BASE_URL=http://localhost:8787` and `CONTENT_URL=http://127.0.0.1:8787`: one port, two hosts, separate cookies.

- [ ] **Step 1: Write `server.test.ts`.** Start on ports 0 with a temporary `DATA_DIR` and mock auth. Assert: the management port answers `/auth/login` with 200 and the content port answers it with 404; a publish over REST followed by a handoff and a page fetch on the content port returns the page; startup with `DATA_DIR` unset throws naming it; data survives `close()` and a restart.
- [ ] **Step 2: Write `worker.test.ts`** using `SELF.fetch` from `cloudflare:test`. Assert: `http://localhost/auth/login` returns 200 and `http://127.0.0.1/auth/login` returns 404; publish over REST, then `database_query` over REST, both succeed against D1, R2, and the Durable Object; a missing config value produces a 500 whose body names the variable.
- [ ] **Step 3: Run `npm run test:all`.** Expected: FAIL.
- [ ] **Step 4: Implement.** Fill the example env files with placeholder values and one comment line per variable.
- [ ] **Step 5: Run `npm run test:all`.** Expected: PASS.
- [ ] **Step 6: Try it by hand.** Run `npm run dev` with mock auth, log in, publish with `curl`, and open the page. Then run `npm run dev:worker` and repeat.
- [ ] **Step 7: Commit.** `feat: add Node and Worker entry points`

---

### Task 14: Plugins and skills

**Files:**
- Create: `plugins/skills/artifactory/SKILL.md`, `plugins/skills/artifactory-database/SKILL.md`, `plugins/claude-code/.claude-plugin/plugin.json`, `plugins/claude-code/.mcp.json`, `plugins/claude-code/hooks/hooks.json`, `plugins/claude-code/hooks/ensure-project.mjs`, `plugins/codex/plugin.json`, `plugins/codex/mcp.json`, `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`, `scripts/build-plugins.mjs`
- Test: `test/plugins/ensure-project.test.ts`, `test/plugins/plugins.test.ts`

**Interfaces:**
- Produces: `ensure-project.mjs`, a Node script with no dependencies. It reads the hook's JSON from stdin, uses its `cwd`, and exits 0 in every case so it never blocks a tool call.

Hook behavior:

1. The project root is `git rev-parse --show-toplevel`, or `cwd` when that fails.
2. If `<root>/.artifactory.json` exists, do nothing.
3. Otherwise, name the project after the main checkout: the parent directory of `git rev-parse --path-format=absolute --git-common-dir`, or the root's own name outside a repository. This gives a worktree its repository's name. Write `{ "project": "<slugified name>" }`.
4. Tell the agent, through the hook's additional-context output: `Created .artifactory.json with project "<slug>". Call project_list. If this project already exists under another name, edit the file to use that name.`

- [ ] **Step 1: Read the current docs** for Claude Code plugins and hooks (`https://code.claude.com/docs/en/plugins-reference`, `.../hooks`) and for Codex plugins (`https://developers.openai.com/codex/plugins/build`). Confirm: the `PreToolUse` matcher that selects a plugin's MCP tools (expected `mcp__plugin_artifactory_artifactory__.*`), the output field that passes context to the agent, and whether Codex supports hooks. If Codex does, register the same script there.
- [ ] **Step 2: Verify the account source.** In Claude Code, check whether the email in the agent's context changes after `/login` in a running session. Find how Codex exposes its logged-in account. If either is unreliable, have the skill name a command the agent runs to read the account, and record what you found in the skill.
- [ ] **Step 3: Write `ensure-project.test.ts`,** running the script as a child process in temporary directories.

```ts
test('creates the file in a plain directory named after the directory', ...);      // dir 'My Proj' → {"project":"my-proj"}
test('creates the file at the git root when run from a subdirectory', ...);
test('in a worktree, names the project after the main checkout', ...);
test('leaves an existing file unchanged and prints nothing', ...);
test('exits 0 on malformed stdin', ...);
test('exits 0 when the directory is read-only', ...);
```

- [ ] **Step 4: Write `plugins.test.ts`:** each JSON manifest parses; the Claude Code `.mcp.json` has `type: "http"`, the URL `${ARTIFACTORY_URL}/mcp`, and the header `Authorization: Bearer ${ARTIFACTORY_SECRET}`; the Codex `mcp.json` names `ARTIFACTORY_SECRET` as its bearer token variable; the skills in both plugins match `plugins/skills/` byte for byte; each `SKILL.md` has `name` and `description` frontmatter; no file under `plugins/` contains a secret-shaped string.
- [ ] **Step 5: Run.** Expected: FAIL.
- [ ] **Step 6: Implement.** `build-plugins.mjs` copies `plugins/skills/` into both plugins; commit the copies so the plugins install straight from git. Write the skills:
  - `artifactory`: when to publish; read `.artifactory.json` for the project; pass the logged-in account as `account`, and the machine's hostname and the project root as `hostname` and `directory`; publish, then update with `base_version`; on a conflict, read the current version, merge, and publish again; use the `curl` multipart upload for binary files or files over 1 MB; pages may load libraries only from the CDN allowlist.
  - `artifactory-database`: create a database; read the schema before writing queries; one statement per entry, lists run as a transaction; the statement limits; `window.artifactory.query` and `schema` from a page, with a ten-line example.
- [ ] **Step 7: Run.** Expected: PASS.
- [ ] **Step 8: Install the Claude Code plugin locally** against `npm run dev` and publish one artifact from a session. Confirm the hook wrote `.artifactory.json` and the version shows the right account.
- [ ] **Step 9: Commit.** `feat: add Claude Code and Codex plugins`

---

### Task 15: README, deployment, and final checks

**Files:**
- Create: `README.md`

- [ ] **Step 1: Write the README.** Sections: what it is (three sentences); local development with mock login; real Google login on localhost (create an OAuth client in Google Cloud, add `http://localhost:8787/auth/callback` as a redirect URI, set the two credentials, set `AUTH_MODE=google`); running on a tailnet server (`tailscale serve` for each port, with `BASE_URL` and `CONTENT_URL` set to the two HTTPS addresses); deploying to Cloudflare (create D1 and R2, apply migrations, set secrets with `wrangler secret put`, bind two hostnames); installing each plugin and setting `ARTIFACTORY_URL` and `ARTIFACTORY_SECRET` per machine; the security model in one short section, including the shared-content-origin limit from the spec.
- [ ] **Step 2: Run the full check.** `npm run typecheck && npm run test:all -- --coverage`. Expected: all pass; coverage at or above 80%.
- [ ] **Step 3: Review the security checklist** against the diff: no hardcoded secrets, input validated at each route, parameterized metadata queries, escaped HTML output, auth on every route, error messages free of internals.
- [ ] **Step 4: Have Alaina test real Google login** on localhost with her credentials.
- [ ] **Step 5: Deploy to Cloudflare** only when Alaina asks, using the two hostnames she chooses.
- [ ] **Step 6: Commit.** `docs: add README`
