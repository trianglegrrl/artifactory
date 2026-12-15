import { createService } from '../core/service';
import { newId } from '../core/ids';
import { loadConfig } from '../http/config';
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

type Apps = {
  contentHostname: string;
  management: ReturnType<typeof createManagementApp>;
  content: ReturnType<typeof createContentApp>;
};

/** Vars and secrets arrive as string properties on env, next to the bindings. */
function stringSettings(env: Env): Record<string, string> {
  const entries = Object.entries(env as Record<string, unknown>);
  return Object.fromEntries(entries.filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

function buildApps(env: Env): Apps {
  const config = loadConfig(stringSettings(env));
  const meta = openD1Metadata(env.DB);
  const now = () => new Date();
  const service = createService({
    meta, blobs: openR2Blobs(env.BLOBS), engine: openDurableEngine(env.SHARED_DB), now, newId, contentUrl: config.contentUrl,
  });
  const google = config.authMode === 'google' ? createGoogleClient(config) : undefined;
  const deps = { service, meta, config, now, ...(google && { google }) };
  return {
    contentHostname: new URL(config.contentUrl).hostname,
    management: createManagementApp(deps),
    content: createContentApp(deps),
  };
}

/**
 * Returns a fetch handler that builds both apps on its first request and reuses them after, since env is stable
 * for the life of an isolate. A configuration error answers 500 naming the settings (never their values) and is
 * retried on the next request.
 */
export function createFetchHandler() {
  let apps: Apps | undefined;
  return async (request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> => {
    try {
      apps ??= buildApps(env);
    } catch (err) {
      const message = `Artifactory is not configured: ${(err as Error).message}`;
      console.error(message);
      return new Response(message, { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    const app = new URL(request.url).hostname === apps.contentHostname ? apps.content : apps.management;
    return app.fetch(request, env, ctx);
  };
}

const handle = createFetchHandler();

export default {
  fetch: (request, env, ctx) => handle(request, env, ctx),
} satisfies ExportedHandler<Env>;
