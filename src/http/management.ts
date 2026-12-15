import { Hono } from 'hono';
import type { MetadataStore } from '../core/types';
import type { Service } from '../core/service';
import { apiRoutes } from './api';
import type { Config } from './config';
import type { GoogleClient } from './google';
import { errorResponse, fail, securityHeaders } from './respond';

export type AppDeps = {
  service: Service;
  meta: MetadataStore;
  config: Config;
  now: () => Date;
  google?: GoogleClient;
};

export function createManagementApp(deps: AppDeps): Hono {
  const app = new Hono();
  app.use('*', securityHeaders);
  app.route('/api', apiRoutes(deps));
  app.onError((err, c) => errorResponse(c, err));
  app.notFound((c) => fail(c, 404, 'Not found.'));
  return app;
}
