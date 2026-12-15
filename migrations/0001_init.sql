CREATE TABLE projects (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  current_version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX artifacts_project_idx ON artifacts (project);

CREATE TABLE versions (
  artifact_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  label TEXT,
  account TEXT NOT NULL,
  machine TEXT NOT NULL,
  hostname TEXT,
  directory TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (artifact_id, number)
);

CREATE TABLE files (
  artifact_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  path TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (artifact_id, version, path)
);
CREATE INDEX files_hash_idx ON files (hash);

CREATE TABLE databases (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  name TEXT NOT NULL,
  account TEXT NOT NULL,
  machine TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project, name)
);

CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  machine TEXT NOT NULL,
  account TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX audit_at_idx ON audit (at);

CREATE TABLE used_codes (
  nonce TEXT PRIMARY KEY,
  expires_at TEXT NOT NULL
);
