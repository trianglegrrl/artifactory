import {
  applyEdits, decodeUtf8, hashInputs, mergeFiles, toFileRows, validateFileInputs,
  type FileInput, type StoredFile,
} from './artifact-files';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { checkProjectSlug } from './ids';
import type {
  Actor, Artifact, ArtifactListing, BlobStore, FileRow, MetadataStore, Project, ProjectSummary, Version,
} from './types';

export type { FileInput } from './artifact-files';

export type ArtifactDeps = {
  meta: MetadataStore;
  blobs: BlobStore;
  now: () => Date;
  newId: () => string;
  contentUrl: string;
};

/** What list views show: no file list, so listing costs one store call however many artifacts there are. */
export type ArtifactSummary = ArtifactListing & { url: string };

export type ArtifactView = ArtifactSummary & {
  files: { path: string; contentType: string; size: number }[];
};

/** Longest title, description, and label, in characters. */
export const TEXT_LIMITS = { title: 200, description: 2000, label: 100 } as const;

export type PublishInput = {
  artifactId?: string; project: string; createProject?: boolean; title?: string; description?: string;
  label?: string; baseVersion?: number; force?: boolean; files: FileInput[];
};

export type EditInput = {
  artifactId: string; path: string; edits: { oldStr: string; newStr: string }[];
  baseVersion: number; force?: boolean; label?: string;
};

type AuditAction = 'artifact.publish' | 'artifact.edit';

async function audit(d: ArtifactDeps, actor: Actor, action: string, target: string, detail: string | null = null) {
  await d.meta.addAudit({
    at: d.now().toISOString(), machine: actor.machine, account: actor.account, action, target, detail,
  });
}

/** The content-origin URL that serves an artifact's current version. */
export function artifactUrl(contentUrl: string, id: string): string {
  return `${contentUrl}/a/${id}/`;
}

async function viewAt(d: ArtifactDeps, a: Artifact, version = a.currentVersion): Promise<ArtifactView> {
  const [files, versions] = await Promise.all([d.meta.listFiles(a.id, version), d.meta.listVersions(a.id)]);
  const author = versions.find((v) => v.number === version);
  return {
    ...a,
    url: artifactUrl(d.contentUrl, a.id),
    files: files.map((f) => ({ path: f.path, contentType: f.contentType, size: f.size })),
    lastAuthor: { account: author?.account ?? '', machine: author?.machine ?? '' },
  };
}

async function requireArtifact(d: ArtifactDeps, id: string): Promise<Artifact> {
  const a = await d.meta.getArtifact(id);
  if (!a) throw new NotFoundError(`Artifact "${id}" does not exist.`);
  return a;
}

async function staleError(d: ArtifactDeps, id: string, base: number | undefined): Promise<ConflictError> {
  const current = await d.meta.getArtifact(id);
  const latest = (await d.meta.listVersions(id))[0];
  const who = latest ? `${latest.account} (${latest.machine})` : 'someone else';
  return new ConflictError(
    `Stale base_version ${base ?? 'unset'}: the artifact is now at version ${current?.currentVersion ?? '?'}, published by ${who}. `
    + 'Read the current version, merge your changes, and publish again with the new base_version.',
  );
}

async function checkBase(d: ArtifactDeps, a: Artifact, input: { baseVersion?: number; force?: boolean }): Promise<void> {
  if (input.force) return;
  if (input.baseVersion === undefined) {
    throw new ValidationError(
      `Updating artifact "${a.id}" needs base_version (its current version is ${a.currentVersion}), or force set to true.`,
    );
  }
  if (input.baseVersion !== a.currentVersion) throw await staleError(d, a.id, input.baseVersion);
}

/** Fails for an unknown project unless creation was requested; returns true when the project must be created. */
async function projectNeedsCreating(d: ArtifactDeps, input: PublishInput): Promise<boolean> {
  checkProjectSlug(input.project);
  if (await d.meta.getProject(input.project)) return false;
  if (!input.createProject) {
    const known = (await d.meta.listProjects()).map((p) => p.slug);
    const list = known.length > 0 ? known.join(', ') : 'none yet';
    throw new ValidationError(
      `Project "${input.project}" does not exist. Existing projects: ${list}. Set create_project to true to create it.`,
    );
  }
  return true;
}

async function createProject(d: ArtifactDeps, actor: Actor, slug: string): Promise<void> {
  await d.meta.createProject({ slug, name: slug, createdAt: d.now().toISOString() });
  await audit(d, actor, 'project.create', slug);
}

function checkTitle(title: string | undefined, required: boolean): void {
  if (title === undefined ? required : !title.trim()) {
    throw new ValidationError(required ? 'A new artifact needs a title.' : 'The title must not be empty.');
  }
}

function checkTextLengths(input: { title?: string; description?: string; label?: string }): void {
  for (const field of ['title', 'description', 'label'] as const) {
    const value = input[field];
    const max = TEXT_LIMITS[field];
    if (value !== undefined && value.length > max) {
      throw new ValidationError(`The ${field} is ${value.length} characters; the limit is ${max.toLocaleString('en-US')}.`);
    }
  }
}

function checkHasIndex(files: readonly StoredFile[]): void {
  if (!files.some((f) => f.path === 'index.html')) {
    throw new ValidationError('Every version needs an index.html file; this publish would leave none.');
  }
}

async function writeVersion(
  d: ArtifactDeps, actor: Actor, artifact: Artifact, input: PublishInput, files: StoredFile[], action: AuditAction,
): Promise<Artifact> {
  const now = d.now().toISOString();
  const next: Artifact = { ...artifact, currentVersion: artifact.currentVersion + 1, updatedAt: now };
  const version: Version = {
    artifactId: artifact.id, number: next.currentVersion, label: input.label ?? null,
    account: actor.account, machine: actor.machine,
    hostname: actor.hostname ?? null, directory: actor.directory ?? null, createdAt: now,
  };
  try {
    await d.meta.createVersion(next, version, toFileRows(artifact.id, next.currentVersion, files));
  } catch (err) {
    if (err instanceof ConflictError && artifact.currentVersion > 0) {
      throw await staleError(d, artifact.id, input.baseVersion ?? artifact.currentVersion);
    }
    throw err;
  }
  await audit(d, actor, action, artifact.id, `version ${next.currentVersion}`);
  return next;
}

async function publishAs(d: ArtifactDeps, actor: Actor, input: PublishInput, action: AuditAction): Promise<ArtifactView> {
  checkTextLengths(input);
  validateFileInputs(input.files);
  checkProjectSlug(input.project);
  const existing = input.artifactId === undefined ? null : await requireArtifact(d, input.artifactId);
  if (existing && existing.project !== input.project) {
    throw new ValidationError(`Artifact "${existing.id}" belongs to project "${existing.project}", not "${input.project}".`);
  }
  if (existing) await checkBase(d, existing, input);
  const needsProject = existing ? false : await projectNeedsCreating(d, input);
  checkTitle(input.title, !existing);

  const hashed = await hashInputs(input.files);
  const previous = existing ? await d.meta.listFiles(existing.id, existing.currentVersion) : [];
  const files = mergeFiles(previous, input.files, hashed);
  checkHasIndex(files);

  if (needsProject) await createProject(d, actor, input.project);
  for (const f of hashed.values()) await d.blobs.put(f.hash, f.bytes);
  const now = d.now().toISOString();
  const base: Artifact = existing ?? {
    id: d.newId(), project: input.project, title: input.title ?? '', description: '', currentVersion: 0, createdAt: now, updatedAt: now,
  };
  const withText = {
    ...base, title: input.title ?? base.title, description: input.description ?? base.description,
  };
  const saved = await writeVersion(d, actor, withText, input, files, action);
  return viewAt(d, saved);
}

export function publish(d: ArtifactDeps, actor: Actor, input: PublishInput): Promise<ArtifactView> {
  return publishAs(d, actor, input, 'artifact.publish');
}

async function readBlob(d: ArtifactDeps, row: FileRow): Promise<Uint8Array> {
  const bytes = await d.blobs.get(row.hash);
  if (!bytes) throw new NotFoundError(`The stored bytes for "${row.path}" are missing.`);
  return bytes;
}

export async function edit(d: ArtifactDeps, actor: Actor, input: EditInput): Promise<ArtifactView> {
  if (input.edits.length === 0) throw new ValidationError('An edit needs at least one replacement.');
  checkTextLengths(input);
  const artifact = await requireArtifact(d, input.artifactId);
  await checkBase(d, artifact, input);
  const row = (await d.meta.listFiles(artifact.id, artifact.currentVersion)).find((f) => f.path === input.path);
  if (!row) throw new NotFoundError(`File "${input.path}" does not exist in artifact "${artifact.id}".`);
  const text = decodeUtf8(row.path, await readBlob(d, row));
  const content = new TextEncoder().encode(applyEdits(row.path, text, input.edits));
  return publishAs(d, actor, {
    artifactId: artifact.id, project: artifact.project, baseVersion: input.baseVersion, force: input.force,
    label: input.label, files: [{ path: row.path, content, contentType: row.contentType }],
  }, 'artifact.edit');
}

export async function read(
  d: ArtifactDeps, artifactId: string, opts: { version?: number; paths?: string[] } = {},
): Promise<ArtifactView & { contents: Record<string, string> }> {
  const artifact = await requireArtifact(d, artifactId);
  const version = opts.version ?? artifact.currentVersion;
  const rows = await d.meta.listFiles(artifactId, version);
  if (version !== artifact.currentVersion && rows.length === 0) {
    throw new NotFoundError(`Artifact "${artifactId}" has no version ${version}.`);
  }
  const contents: Record<string, string> = {};
  for (const path of opts.paths ?? []) {
    const row = rows.find((f) => f.path === path);
    if (!row) throw new NotFoundError(`File "${path}" does not exist in version ${version} of artifact "${artifactId}".`);
    contents[path] = decodeUtf8(path, await readBlob(d, row));
  }
  return { ...(await viewAt(d, artifact, version)), contents };
}

export async function file(
  d: ArtifactDeps, artifactId: string, version: number | undefined, path: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const artifact = await d.meta.getArtifact(artifactId);
  if (!artifact) return null;
  const rows = await d.meta.listFiles(artifactId, version ?? artifact.currentVersion);
  const row = rows.find((f) => f.path === path);
  const bytes = row ? await d.blobs.get(row.hash) : null;
  return row && bytes ? { bytes, contentType: row.contentType } : null;
}

export async function list(d: ArtifactDeps, project?: string): Promise<ArtifactSummary[]> {
  const artifacts = await d.meta.listArtifacts(project);
  return artifacts.map((a) => ({ ...a, url: artifactUrl(d.contentUrl, a.id) }));
}

export function versions(d: ArtifactDeps, artifactId: string): Promise<Version[]> {
  return d.meta.listVersions(artifactId);
}

export function projects(d: ArtifactDeps): Promise<ProjectSummary[]> {
  return d.meta.listProjects();
}

export async function remove(d: ArtifactDeps, actor: Actor, artifactId: string): Promise<void> {
  await requireArtifact(d, artifactId);
  const orphaned = await d.meta.deleteArtifact(artifactId);
  // Best effort: a concurrent publish may have re-referenced a hash, and a failed delete only leaves an orphan blob.
  await Promise.allSettled(orphaned.map((hash) => d.blobs.delete(hash)));
  await audit(d, actor, 'artifact.delete', artifactId);
}
