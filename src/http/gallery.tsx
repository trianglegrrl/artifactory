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
    console.error('Row count failed:', err instanceof Error ? err.name : 'unknown error');
    return null;
  }
}

async function countAll(deps: AppDeps, email: string, project: string, db: string, tables: TableSchema[]) {
  const counts = await Promise.all(tables.map((t) => countRows(deps, email, project, db, t.name)));
  return new Map(tables.map((t, i) => [t.name, counts[i] ?? null] as const));
}

/** Routes for the signed-in gallery, mounted at the root of the management app. */
export function galleryRoutes(deps: AppDeps): Hono<SessionEnv> {
  const gallery = new Hono<SessionEnv>();
  const viewer = (c: Ctx) => ({ email: c.var.email, now: deps.now(), contentUrl: deps.config.contentUrl });
  const notFound = (c: Ctx, message: string) => c.html(<NotFoundPage viewer={viewer(c)} message={message} />, 404);
  for (const path of ['/', '/projects/*', '/artifacts/*']) {
    gallery.use(path, requireSession(deps));
    gallery.use(path, async (c, next) => {
      await next();
      c.header('Cache-Control', 'no-store');
    });
  }

  gallery.get('/', async (c) => c.html(<ProjectListPage viewer={viewer(c)} projects={await deps.service.projects()} />));

  gallery.get('/projects/:slug', async (c) => {
    const slug = c.req.param('slug');
    if (!(await deps.meta.getProject(slug))) return notFound(c, `No project named "${slug}".`);
    const [artifacts, records] = await Promise.all([deps.service.list(slug), deps.service.dbList(slug)]);
    const databases = await Promise.all(records.map(async (record) => ({
      record, tables: (await deps.service.dbSchema(slug, record.name)).length,
    })));
    return c.html(<ProjectPage viewer={viewer(c)} slug={slug} artifacts={artifacts} databases={databases} />);
  });

  gallery.get('/artifacts/:id', async (c) => {
    const id = c.req.param('id');
    const artifact = await orNull(deps.service.read(id, { paths: [] }));
    if (!artifact) return notFound(c, `No artifact with id "${id}".`);
    const versions = await deps.service.versions(id);
    return c.html(<ArtifactPage viewer={viewer(c)} artifact={artifact} versions={versions} />);
  });

  gallery.get('/projects/:slug/databases/:name', async (c) => {
    const { slug, name } = c.req.param();
    const tables = await orNull(deps.service.dbSchema(slug, name));
    if (!tables) return notFound(c, `No database named "${name}" in project "${slug}".`);
    const counts = await countAll(deps, c.var.email, slug, name, tables);
    return c.html(<DatabasePage viewer={viewer(c)} project={slug} name={name} tables={tables} counts={counts} />);
  });

  gallery.post('/artifacts/:id/delete', requireSameOrigin(deps.config.baseUrl), async (c) => {
    const id = c.req.param('id');
    const artifact = await orNull(deps.service.read(id, { paths: [] }));
    if (!artifact) return notFound(c, `No artifact with id "${id}".`);
    await deps.service.remove(viewerActor(c.var.email), id);
    return c.redirect(`/projects/${encodeURIComponent(artifact.project)}`, 303);
  });
  return gallery;
}
