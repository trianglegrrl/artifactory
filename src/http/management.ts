import { Hono } from 'hono';
import type { MetadataStore } from '../core/types';
import type { Service } from '../core/service';
import { mountMcp } from '../mcp/tools';
import { apiRoutes } from './api';
import type { Config } from './config';
import { createGoogleClient, type GoogleClient } from './google';
import { loginRoutes } from './login';
import { galleryRoutes } from './gallery';
import { errorResponse, fail, htmlPolicy, securityHeaders } from './respond';
import { requireSession, type SessionEnv } from './session';

export type AppDeps = {
  service: Service;
  meta: MetadataStore;
  config: Config;
  now: () => Date;
  google?: GoogleClient;
};

export function createManagementApp(deps: AppDeps): Hono<SessionEnv> {
  const app = new Hono<SessionEnv>();
  const google = deps.google ?? (deps.config.authMode === 'google' ? createGoogleClient(deps.config) : undefined);
  app.use('*', securityHeaders);
  app.use('*', htmlPolicy(deps.config.contentUrl));
  app.route('/api', apiRoutes(deps));
  mountMcp(app, deps);
  app.route('/auth', loginRoutes(deps, google));
  app.route('/', galleryRoutes(deps));
  app.onError((err, c) => errorResponse(c, err));
  app.notFound((c) => fail(c, 404, 'Not found.'));
  return app;
}
