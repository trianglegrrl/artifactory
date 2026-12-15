import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { contentAuthRoutes, requirePageViewer, type ContentEnv } from './content-auth';
import { contentDbRoutes } from './content-db';
import type { AppDeps } from './management';
import { contentPolicy, injectScript } from './page-script';
import { errorResponse, fail } from './respond';

const ARTIFACT_ID = /^[a-z0-9]{12}$/;
const VERSION = /^[1-9]\d*$/;
const INDEX = 'index.html';

/** A request under /a/: a redirect target that adds the trailing slash, or the file to serve. */
type PageTarget =
  | { kind: 'redirect'; location: string }
  | { kind: 'file'; artifactId: string; version: number | undefined; path: string };

function decodeSegments(segments: string[]): string | null {
  try {
    return segments.map((s) => decodeURIComponent(s)).join('/');
  } catch {
    return null;
  }
}

function parseVersion(text: string): number | null {
  const n = Number(text);
  return VERSION.test(text) && Number.isSafeInteger(n) ? n : null;
}

/**
 * Parses `/a/<id>[/v/<n>]/<path>` from the raw, still-encoded pathname. Returns null for anything
 * malformed. Publish rejects a file named `v` or under `v/`, which the version route would shadow.
 */
function parsePagePath(pathname: string, search: string): PageTarget | null {
  const [, , artifactId, ...rest] = pathname.split('/');
  if (!artifactId || !ARTIFACT_ID.test(artifactId)) return null;
  if (rest.length === 0) return { kind: 'redirect', location: `/a/${artifactId}/${search}` };
  if (rest[0] !== 'v') {
    const path = decodeSegments(rest);
    return path === null ? null : { kind: 'file', artifactId, version: undefined, path: path || INDEX };
  }
  const version = parseVersion(rest[1] ?? '');
  if (version === null) return null;
  if (rest.length === 2) return { kind: 'redirect', location: `/a/${artifactId}/v/${version}/${search}` };
  const path = decodeSegments(rest.slice(2));
  return path === null ? null : { kind: 'file', artifactId, version, path: path || INDEX };
}

const notFoundText = (c: Context) => c.text('Not found.', 404);

async function servePage(c: Context, deps: AppDeps): Promise<Response> {
  const url = new URL(c.req.url);
  const target = parsePagePath(url.pathname, url.search);
  if (!target) return notFoundText(c);
  if (target.kind === 'redirect') return c.redirect(target.location, 302);
  const file = await deps.service.file(target.artifactId, target.version, target.path);
  if (!file) return notFoundText(c);
  c.header('Content-Type', file.contentType);
  if (target.path !== INDEX) return c.body(file.bytes as Uint8Array<ArrayBuffer>, 200);
  const artifact = await deps.meta.getArtifact(target.artifactId);
  if (!artifact) return notFoundText(c);
  const text = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(file.bytes);
  return c.body(injectScript(text, artifact.project, artifact.id), 200);
}

/** Sets the headers every content response carries, the policy included, so any HTML file is covered; sets no CORS header. */
function contentHeaders(policy: string): MiddlewareHandler {
  return async (c, next) => {
    c.header('Content-Security-Policy', policy);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
    c.header('X-DNS-Prefetch-Control', 'off');
    c.header('Cache-Control', 'private, no-store');
    await next();
  };
}

/** Refuses every service worker script fetch, so no page can install a worker that outlives it. */
const refuseServiceWorkers: MiddlewareHandler = async (c, next) => {
  if (c.req.header('service-worker') === 'script') return c.text('Service workers are not allowed.', 403);
  await next();
};

const isDbPath = (c: Context) => c.req.path.startsWith('/p/');

/** The untrusted content origin: artifact pages, their files, and page queries. No management route exists here. */
export function createContentApp(deps: AppDeps): Hono<ContentEnv> {
  const app = new Hono<ContentEnv>();
  app.use('*', contentHeaders(contentPolicy(deps.config.cdnAllowlist)));
  app.use('*', refuseServiceWorkers);
  app.route('/auth', contentAuthRoutes(deps));
  app.route('/p', contentDbRoutes(deps));
  app.use('/a/*', requirePageViewer(deps));
  app.get('/a/*', (c) => servePage(c, deps));
  app.onError((err, c) => {
    if (isDbPath(c)) return errorResponse(c, err);
    console.error('Unhandled error:', err);
    return c.text('Internal error', 500);
  });
  app.notFound((c) => (isDbPath(c) ? fail(c, 404, 'Not found.') : notFoundText(c)));
  return app;
}
