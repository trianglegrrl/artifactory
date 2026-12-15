import * as artifacts from './artifacts';
import type { ArtifactDeps } from './artifacts';
import type { Actor, DatabaseEngine, ProjectSummary, Version } from './types';

export type { ArtifactView, EditInput, FileInput, PublishInput } from './artifacts';
import type { ArtifactView, EditInput, PublishInput } from './artifacts';

export type ServiceDeps = ArtifactDeps & { engine: DatabaseEngine };

export interface Service {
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

function artifactMethods(d: ServiceDeps) {
  return {
    publish: (actor: Actor, input: PublishInput) => artifacts.publish(d, actor, input),
    edit: (actor: Actor, input: EditInput) => artifacts.edit(d, actor, input),
    read: (id: string, opts?: { version?: number; paths?: string[] }) => artifacts.read(d, id, opts),
    file: (id: string, version: number | undefined, path: string) => artifacts.file(d, id, version, path),
    list: (project?: string) => artifacts.list(d, project),
    versions: (id: string) => artifacts.versions(d, id),
    remove: (actor: Actor, id: string) => artifacts.remove(d, actor, id),
    projects: () => artifacts.projects(d),
  };
}

export function createService(deps: ServiceDeps): Service {
  return { ...artifactMethods(deps) };
}
