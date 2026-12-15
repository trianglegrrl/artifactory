import { Hono, type Context } from 'hono';
import { NotFoundError } from '../core/errors';
import type { Actor, TableSchema } from '../core/types';
import { ArtifactPage, DatabasePage, NotFoundPage, ProjectListPage, ProjectPage } from '../ui/pages';
import type { AppDeps } from './management';
import { requireSameOrigin, requireSession, type SessionEnv } from './session';

type Ctx = Context<SessionEnv>;

const viewerActor = (email: string): Actor => ({ account: email, machine: 'browser' });

async function orNull<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof NotFoundError) return null;
    throw err;
  }
}

/** Counts rows through the service as a page-less actor; returns null when the count fails. */
async function countRows(deps: AppDeps, email: string, project: string, db: string, table: string): Promise<number | null> {
  const quoted = `"${table.replaceAll('"', '""')}"`;
  try {
    const [result] = await deps.service.dbQuery(viewerActor(email), project, db, [{ sql: `SELECT count(*) FROM ${quoted}` }]);
    const value = result?.rows[0]?.[0];
    return typeof value === 'number' ? value : Number.isFinite(Number(value)) ? Number(value) : null;
  } catch (err) {
    const reason = err instanceof Error ? err.name : 'unknown error';
    // JSON quoting keeps a line break or quote in an identifier from forging a log line.
    console.error(`Row count failed for ${JSON.stringify(`${project}/${db}`)} table ${JSON.stringify(table)}: ${reason}`);
    return null;
  }
}

async function countAll(deps: AppDeps, email: string, project: string, db: string, tables: TableSchema[]) {
  const counts = await Promise.all(tables.map((t) => countRows(deps, email, project, db, t.name)));
  return new Map(tables.map((t, i) => [t.name, counts[i] ?? null] as const));
}

async function tableCount(deps: AppDeps, project: string, db: string): Promise<number | null> {
  try {
    return (await deps.service.dbSchema(project, db)).length;
  } catch (err) {
    const reason = err instanceof Error ? err.name : 'unknown error';
    console.error(`Schema read failed for ${JSON.stringify(`${project}/${db}`)}: ${reason}`);
    return null;
  }
}

type Page = (c: Ctx) => Promise<Response> | Response;
type Helpers = { viewer: (c: Ctx) => { email: string; now: Date; contentUrl: string }; notFound: (c: Ctx, m: string) => Response | Promise<Response> };

const projectList = (deps: AppDeps, h: Helpers): Page => async (c) =>
  c.html(<ProjectListPage viewer={h.viewer(c)} projects={await deps.service.projects()} />);

const projectPage = (deps: AppDeps, h: Helpers): Page => async (c) => {
  const slug = c.req.param('slug') ?? '';
  if (!(await deps.meta.getProject(slug))) return h.notFound(c, `No project named "${slug}".`);
  const [artifacts, records] = await Promise.all([deps.service.list(slug), deps.service.dbList(slug)]);
  const databases = await Promise.all(records.map(async (record) => ({ record, tables: await tableCount(deps, slug, record.name) })));
  return c.html(<ProjectPage viewer={h.viewer(c)} slug={slug} artifacts={artifacts} databases={databases} />);
};

const artifactPage = (deps: AppDeps, h: Helpers): Page => async (c) => {
  const id = c.req.param('id') ?? '';
  const artifact = await orNull(deps.service.read(id, { paths: [] }));
  if (!artifact) return h.notFound(c, `No artifact with id "${id}".`);
  const versions = await deps.service.versions(id);
  return c.html(<ArtifactPage viewer={h.viewer(c)} artifact={artifact} versions={versions} />);
};

const databasePage = (deps: AppDeps, h: Helpers): Page => async (c) => {
  const slug = c.req.param('slug') ?? '';
  const name = c.req.param('name') ?? '';
  const tables = await orNull(deps.service.dbSchema(slug, name));
  if (!tables) return h.notFound(c, `No database named "${name}" in project "${slug}".`);
  const counts = await countAll(deps, c.var.email, slug, name, tables);
  return c.html(<DatabasePage viewer={h.viewer(c)} project={slug} name={name} tables={tables} counts={counts} />);
};

const deleteArtifact = (deps: AppDeps, h: Helpers): Page => async (c) => {
  const id = c.req.param('id') ?? '';
  const artifact = await orNull(deps.service.read(id, { paths: [] }));
  if (!artifact) return h.notFound(c, `No artifact with id "${id}".`);
  await deps.service.remove(viewerActor(c.var.email), id);
  return c.redirect(`/projects/${encodeURIComponent(artifact.project)}`, 303);
};

/** Routes for the signed-in gallery, mounted at the root of the management app. */
export function galleryRoutes(deps: AppDeps): Hono<SessionEnv> {
  const gallery = new Hono<SessionEnv>();
  const viewer = (c: Ctx) => ({ email: c.var.email, now: deps.now(), contentUrl: deps.config.contentUrl });
  const h: Helpers = {
    viewer, notFound: (c, message) => c.html(<NotFoundPage viewer={viewer(c)} message={message} />, 404),
  };
  for (const path of ['/', '/projects/*', '/artifacts/*']) {
    gallery.use(path, requireSession(deps));
    gallery.use(path, async (c, next) => {
      await next();
      c.header('Cache-Control', 'no-store');
    });
  }
  gallery.get('/', projectList(deps, h));
  gallery.get('/projects/:slug', projectPage(deps, h));
  gallery.get('/artifacts/:id', artifactPage(deps, h));
  gallery.get('/projects/:slug/databases/:name', databasePage(deps, h));
  gallery.post('/artifacts/:id/delete', requireSameOrigin(deps.config.baseUrl), deleteArtifact(deps, h));
  return gallery;
}
