import type { ArtifactList as ListResult, ArtifactView } from '../core/service';
import type { DatabaseRecord, ProjectSummary, TableSchema, Version } from '../core/types';
import { ArtifactList, type ListQuery } from './artifact-list';
import { Layout } from './layout';
import { relativeTime } from './time';

type Viewer = { email: string; now: Date; contentUrl: string };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const base = (contentUrl: string) => contentUrl.replace(/\/+$/, '');

function Ago({ iso, now }: { iso: string; now: Date }) {
  return <time datetime={iso} title={iso}>{relativeTime(iso, now)}</time>;
}

function OpenLink({ href }: { href: string }) {
  return <a class="button" href={href} target="_blank" rel="noopener noreferrer">Open</a>;
}

export function ProjectListPage({ viewer, projects }: { viewer: Viewer; projects: ProjectSummary[] }) {
  return (
    <Layout title="Projects" email={viewer.email}>
      <h1>Projects</h1>
      {projects.length === 0 ? <p class="empty">No projects yet. Publish an artifact to create one.</p> : (
        <ul class="rows">
          {projects.map((p) => (
            <li>
              <span class="main"><a href={`/projects/${encodeURIComponent(p.slug)}`}>{p.name}</a></span>
              <span class="meta">{plural(p.artifactCount, 'artifact')}</span>
              <span class="meta">{plural(p.databaseCount, 'database')}</span>
              <span class="meta">updated <Ago iso={p.updatedAt} now={viewer.now} /></span>
            </li>
          ))}
        </ul>
      )}
    </Layout>
  );
}

type ListProps = { viewer: Viewer; query: ListQuery; list: ListResult & { error?: string } };

export function AllArtifactsPage({ viewer, query, list, projects }: ListProps & { projects: string[] }) {
  return (
    <Layout title="All artifacts" email={viewer.email}>
      <h1>All artifacts</h1>
      <ArtifactList path="/artifacts" query={query} now={viewer.now} projects={projects} {...list} />
    </Layout>
  );
}

type ProjectProps = ListProps & { slug: string; databases: { record: DatabaseRecord; tables: number | null }[] };

export function ProjectPage({ viewer, slug, query, list, databases }: ProjectProps) {
  return (
    <Layout title={slug} email={viewer.email}>
      <h1>{slug}</h1>
      <h2>Artifacts</h2>
      <ArtifactList path={`/projects/${encodeURIComponent(slug)}`} query={query} now={viewer.now} {...list} />
      <h2>Databases</h2>
      {databases.length === 0 ? <p class="empty">No databases yet.</p> : (
        <ul class="rows">
          {databases.map(({ record, tables }) => (
            <li>
              <span class="main">
                <a href={`/projects/${encodeURIComponent(slug)}/databases/${encodeURIComponent(record.name)}`}>{record.name}</a>
              </span>
              <span class="meta">{tables === null ? '-' : plural(tables, 'table')}</span>
            </li>
          ))}
        </ul>
      )}
    </Layout>
  );
}

function DeleteForm({ id }: { id: string }) {
  return (
    <details>
      <summary>Delete</summary>
      <p>This permanently deletes the artifact and all its versions.</p>
      <form method="post" action={`/artifacts/${encodeURIComponent(id)}/delete`}>
        <button class="danger" type="submit">Delete permanently</button>
      </form>
    </details>
  );
}

type ArtifactProps = { viewer: Viewer; artifact: ArtifactView; versions: Version[] };

export function ArtifactPage({ viewer, artifact, versions }: ArtifactProps) {
  const root = base(viewer.contentUrl);
  const href = (v: Version) => (v.number === artifact.currentVersion ? artifact.url : `${root}/a/${artifact.id}/v/${v.number}/`);
  return (
    <Layout title={artifact.title} email={viewer.email}>
      <p class="meta"><a href={`/projects/${encodeURIComponent(artifact.project)}`}>{artifact.project}</a></p>
      <div class="bar">
        <h1>{artifact.title}</h1>
        <div class="actions"><OpenLink href={artifact.url} /><DeleteForm id={artifact.id} /></div>
      </div>
      <ul class="rows">
        {versions.map((v) => (
          <li>
            <span class="meta">v{v.number}</span>
            <span class="main">{v.label ?? ''}</span>
            <span class="meta">{v.machine} / {v.account}</span>
            <span class="meta"><Ago iso={v.createdAt} now={viewer.now} /></span>
            <OpenLink href={href(v)} />
          </li>
        ))}
      </ul>
    </Layout>
  );
}

type DatabaseProps = {
  viewer: Viewer; project: string; name: string; tables: TableSchema[]; counts: Map<string, number | null>;
};

export function DatabasePage({ viewer, project, name, tables, counts }: DatabaseProps) {
  return (
    <Layout title={name} email={viewer.email}>
      <p class="meta"><a href={`/projects/${encodeURIComponent(project)}`}>{project}</a></p>
      <h1>{name}</h1>
      {tables.length === 0 ? <p class="empty">No tables yet.</p> : tables.map((t) => {
        const count = counts.get(t.name);
        return (
          <section>
            <h2>{t.name} <span class="meta">{count == null ? '-' : plural(count, 'row')}</span></h2>
            <table>
              <thead><tr><th>Column</th><th>Type</th></tr></thead>
              <tbody>{t.columns.map((c) => <tr><td>{c.name}</td><td>{c.type}</td></tr>)}</tbody>
            </table>
          </section>
        );
      })}
    </Layout>
  );
}

export function NotFoundPage({ viewer, message }: { viewer: Viewer; message: string }) {
  return (
    <Layout title="Not found" email={viewer.email}>
      <h1>Not found</h1>
      <p>{message}</p>
      <p><a href="/">Back to projects</a></p>
    </Layout>
  );
}
