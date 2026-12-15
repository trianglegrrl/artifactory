export type Actor = {
  account: string;
  machine: string;
  hostname?: string;
  directory?: string;
  artifactId?: string;
};

export type Project = { slug: string; name: string; createdAt: string };

export type ProjectSummary = Project & { artifactCount: number; databaseCount: number; updatedAt: string };

export type Artifact = {
  id: string;
  project: string;
  title: string;
  description: string;
  currentVersion: number;
  createdAt: string;
  updatedAt: string;
};

export type Author = { account: string; machine: string };

/** An artifact with the author of its current version, as list views show it. */
export type ArtifactListing = Artifact & { lastAuthor: Author };

/** A place in the artifact list, which is ordered by updatedAt, then id, both descending. */
export type ListPosition = { updatedAt: string; id: string };

/** Conditions an artifact must all meet to be listed. */
export type ArtifactFilter = {
  project?: string;
  /** Each word must appear in the title or description; ASCII letter case is ignored. */
  words?: string[];
  /** Account that published the current version; ASCII letter case is ignored. */
  author?: string;
  /** Inclusive. */
  updatedSince?: string;
  /** Exclusive. */
  updatedBefore?: string;
  /** Lists only artifacts that come after this position. */
  after?: ListPosition;
  limit: number;
};

export type Version = {
  artifactId: string;
  number: number;
  label: string | null;
  account: string;
  machine: string;
  hostname: string | null;
  directory: string | null;
  createdAt: string;
};

export type FileRow = {
  artifactId: string;
  version: number;
  path: string;
  contentType: string;
  size: number;
  hash: string;
};

export type DatabaseRecord = {
  id: string;
  project: string;
  name: string;
  account: string;
  machine: string;
  createdAt: string;
};

export type AuditEntry = {
  at: string;
  machine: string;
  account: string;
  action: string;
  target: string;
  detail: string | null;
};

export interface MetadataStore {
  getProject(slug: string): Promise<Project | null>;
  /** Returns at most 1,000 rows. */
  listProjects(): Promise<ProjectSummary[]>;
  createProject(p: Project): Promise<void>;
  getArtifact(id: string): Promise<Artifact | null>;
  /** Most recently updated first, with the author of each current version, in one query; returns at most 1,000 rows. */
  listArtifacts(filter: ArtifactFilter): Promise<ArtifactListing[]>;
  /**
   * Writes the artifact row (insert or update), the version, and its files atomically.
   * Throws ConflictError when version.number already exists for the artifact.
   */
  createVersion(artifact: Artifact, version: Version, files: FileRow[]): Promise<void>;
  /** Newest first; returns at most 1,000 rows. */
  listVersions(artifactId: string): Promise<Version[]>;
  listFiles(artifactId: string, version: number): Promise<FileRow[]>;
  /** Returns the hashes no file references now; a concurrent publish may re-reference them, so delete blobs best-effort. */
  deleteArtifact(id: string): Promise<string[]>;
  getDatabase(project: string, name: string): Promise<DatabaseRecord | null>;
  /** Returns at most 1,000 rows. */
  listDatabases(project: string): Promise<DatabaseRecord[]>;
  /** Throws ConflictError on a duplicate name within the project. */
  createDatabase(d: DatabaseRecord): Promise<void>;
  deleteDatabase(id: string): Promise<void>;
  addAudit(e: AuditEntry): Promise<void>;
  /** Newest first; returns at most 1,000 rows. */
  listAudit(limit: number): Promise<AuditEntry[]>;
  /** Returns false when the nonce was used before. */
  useCode(nonce: string, expiresAt: string): Promise<boolean>;
}

/** Content-addressed file bytes, keyed by a 64-character lowercase hex SHA-256 hash. */
export interface BlobStore {
  /** Idempotent: storing the same hash twice succeeds. */
  put(hash: string, bytes: Uint8Array): Promise<void>;
  get(hash: string): Promise<Uint8Array | null>;
  /** Resolves when the hash is absent. */
  delete(hash: string): Promise<void>;
}

export type Statement = { sql: string; params?: unknown[] };

/**
 * Integers beyond Number.MAX_SAFE_INTEGER come back as strings on Node and as rounded numbers on
 * Cloudflare; store such values as TEXT.
 */
export type StatementResult = {
  columns: string[];
  rows: unknown[][];
  /** Rows the statement changed; 0 for a SELECT and for DDL. */
  rowsWritten: number;
  /** True when the statement had more than 1,000 rows and the rest were dropped. */
  truncated: boolean;
};

export type TableSchema = {
  name: string;
  columns: { name: string; type: string; notNull: boolean; primaryKey: boolean }[];
  indexes: { name: string; unique: boolean; columns: string[] }[];
};

/** Runs guarded SQL against isolated databases, one per id. */
export interface DatabaseEngine {
  /** Throws ConflictError when the id exists and ValidationError when the id is malformed. */
  create(id: string): Promise<void>;
  drop(id: string): Promise<void>;
  /** Runs all statements in one transaction. Throws NotFoundError for an unknown id and ValidationError for rejected or failing SQL. */
  exec(id: string, statements: Statement[]): Promise<StatementResult[]>;
  schema(id: string): Promise<TableSchema[]>;
}
