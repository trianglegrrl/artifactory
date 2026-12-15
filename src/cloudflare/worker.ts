import { createService } from '../core/service';
import { newId } from '../core/ids';
import { ConfigError, loadConfig } from '../http/config';
import { createContentApp } from '../http/content';
import { createGoogleClient } from '../http/google';
import { createManagementApp } from '../http/management';
import { openR2Blobs } from './blobs';
import { openDurableEngine, SharedDatabase } from './engine';
import { openD1Metadata } from './metadata';

export { SharedDatabase };

export type Env = {
  DB: D1Database;
  BLOBS: R2Bucket;
  SHARED_DB: DurableObjectNamespace<SharedDatabase>;
};

const NOT_CONFIGURED = 'Artifactory is not configured. See the server log.';
const TEXT = { 'content-type': 'text/plain; charset=utf-8' };

type Apps = {
  managementHostname: string;
  contentHostname: string;
  management: ReturnType<typeof createManagementApp>;
  content: ReturnType<typeof createContentApp>;
};

/** Vars and secrets arrive as string properties on env, next to the bindings. */
function stringSettings(env: Env): Record<string, string> {
  const entries = Object.entries(env as Record<string, unknown>);
  return Object.fromEntries(entries.filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

/** URL hostnames are already lowercase and portless; this also drops one trailing dot (`example.com.`). */
function hostnameOf(url: string): string {
  const { hostname } = new URL(url);
  return hostname.endsWith('.') ? hostname.slice(0, -1) : hostname;
}

function buildApps(env: Env): Apps {
  const config = loadConfig(stringSettings(env));
  const managementHostname = hostnameOf(config.baseUrl);
  const contentHostname = hostnameOf(config.contentUrl);
  if (managementHostname === contentHostname) {
    throw new ConfigError('BASE_URL and CONTENT_URL must use different hostnames, because the Worker routes by hostname.');
  }
  const meta = openD1Metadata(env.DB);
  const now = () => new Date();
  const service = createService({
    meta, blobs: openR2Blobs(env.BLOBS), engine: openDurableEngine(env.SHARED_DB), now, newId, contentUrl: config.contentUrl,
  });
  const google = config.authMode === 'google' ? createGoogleClient(config) : undefined;
  const deps = { service, meta, config, now, ...(google && { google }) };
  return {
    managementHostname,
    contentHostname,
    management: createManagementApp(deps),
    content: createContentApp(deps),
  };
}

function logStartupFailure(err: unknown): void {
  if (err instanceof ConfigError) console.error(`Artifactory is not configured: ${err.message}`);
  else console.error('Artifactory failed to start:', err);
}

/** Picks the app for an exact hostname match; any other host gets neither. */
function appFor(apps: Apps, url: string) {
  const hostname = hostnameOf(url);
  if (hostname === apps.managementHostname) return apps.management;
  if (hostname === apps.contentHostname) return apps.content;
  return undefined;
}

/**
 * Returns a fetch handler that builds both apps on its first request and reuses them after, since env is stable
 * for the life of an isolate. A startup failure answers a fixed 500 body, logs the detail, and is retried on the
 * next request.
 */
export function createFetchHandler() {
  let apps: Apps | undefined;
  return async (request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> => {
    try {
      apps ??= buildApps(env);
    } catch (err) {
      logStartupFailure(err);
      return new Response(NOT_CONFIGURED, { status: 500, headers: TEXT });
    }
    const app = appFor(apps, request.url);
    if (!app) return new Response('Not found.', { status: 404, headers: TEXT });
    return app.fetch(request, env, ctx);
  };
}

const handle = createFetchHandler();

export default {
  fetch: (request, env, ctx) => handle(request, env, ctx),
} satisfies ExportedHandler<Env>;
