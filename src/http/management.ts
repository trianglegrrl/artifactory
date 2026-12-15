import { Hono } from 'hono';
import { html } from 'hono/html';
import type { MetadataStore } from '../core/types';
import type { Service } from '../core/service';
import { apiRoutes } from './api';
import type { Config } from './config';
import { createGoogleClient, type GoogleClient } from './google';
import { loginRoutes } from './login';
import { errorResponse, fail, securityHeaders } from './respond';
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
  app.route('/api', apiRoutes(deps));
  app.route('/auth', loginRoutes(deps, google));
  // Placeholder home page; Task 11 replaces it with the gallery.
  app.use('/', requireSession(deps));
  app.get('/', (c) => c.html(html`<!doctype html><title>Artifactory</title><p>Signed in as ${c.var.email}</p>`));
  app.onError((err, c) => errorResponse(c, err));
  app.notFound((c) => fail(c, 404, 'Not found.'));
  return app;
}
