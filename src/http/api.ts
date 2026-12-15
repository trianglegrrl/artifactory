import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { ValidationError } from '../core/errors';
import type { FileInput } from '../core/service';
import type { Actor, Statement } from '../core/types';
import {
  createDbSchema, decodeFiles, editSchema, listQuerySchema, publishSchema, querySchema, toEditInput, toListInput,
  toPublishInput, uploadMetaSchema,
} from './api-schemas';
import { jsonSafeRows } from './json-rows';
import { actorFor, machineFor } from './machine-auth';
import type { AppDeps } from './management';
import { fail, ok } from './respond';

type Env = { Variables: { actor: Actor } };

async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new ValidationError('The request body must be valid JSON.');
  }
}

function parseVersion(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const n = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(n) || n < 1) {
    throw new ValidationError('version must be a positive whole number.');
  }
  return n;
}

async function readUpload(c: Context): Promise<{ meta: unknown; files: FileInput[] }> {
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    throw new ValidationError('The request body must be multipart form data.');
  }
  const metaField = form.get('meta');
  if (typeof metaField !== 'string') throw new ValidationError('The upload needs a "meta" field with JSON text.');
  let meta: unknown;
  try {
    meta = JSON.parse(metaField);
  } catch {
    throw new ValidationError('The "meta" field must be valid JSON.');
  }
  const files: FileInput[] = [];
  for (const [path, value] of form.entries()) {
    if (path === 'meta') continue;
    if (typeof value === 'string') throw new ValidationError(`Field "${path}" must be a file part.`);
    files.push({ path, content: new Uint8Array(await value.arrayBuffer()) });
  }
  return { meta, files };
}

export const MAX_REQUEST_BYTES = 64 * 1024 * 1024;
export const limitBody = bodyLimit({
  maxSize: MAX_REQUEST_BYTES,
  onError: (c) => fail(c, 413, 'The request body is larger than 64 MB.'),
});

function artifactRoutes(api: Hono<Env>, { service }: AppDeps): void {
  api.post('/artifacts', async (c) => {
    const body = publishSchema.parse(await jsonBody(c));
    return ok(c, await service.publish(c.get('actor'), toPublishInput(body, decodeFiles(body.files))));
  });
  api.post('/artifacts/upload', async (c) => {
    const { meta, files } = await readUpload(c);
    return ok(c, await service.publish(c.get('actor'), toPublishInput(uploadMetaSchema.parse(meta), files)));
  });
  api.post('/artifacts/:id/edit', async (c) => {
    const body = editSchema.parse(await jsonBody(c));
    return ok(c, await service.edit(c.get('actor'), toEditInput(c.req.param('id'), body)));
  });
  api.get('/artifacts', async (c) => ok(c, await service.list(toListInput(listQuerySchema.parse(c.req.query())))));
  api.get('/artifacts/:id', async (c) => {
    const paths = c.req.query('paths')?.split(',').filter((p) => p !== '');
    const version = parseVersion(c.req.query('version'));
    return ok(c, await service.read(c.req.param('id'), { ...(version !== undefined && { version }), ...(paths && { paths }) }));
  });
  api.get('/artifacts/:id/versions', async (c) => ok(c, await service.versions(c.req.param('id'))));
  api.delete('/artifacts/:id', async (c) => {
    await service.remove(c.get('actor'), c.req.param('id'));
    return ok(c, null);
  });
}

function databaseRoutes(api: Hono<Env>, { service }: AppDeps): void {
  api.get('/projects', async (c) => ok(c, await service.projects()));
  api.get('/projects/:project/databases', async (c) => ok(c, await service.dbList(c.req.param('project'))));
  api.post('/projects/:project/databases', async (c) => {
    const { name } = createDbSchema.parse(await jsonBody(c));
    return ok(c, await service.dbCreate(c.get('actor'), c.req.param('project'), name));
  });
  api.delete('/projects/:project/databases/:name', async (c) => {
    await service.dbDrop(c.get('actor'), c.req.param('project'), c.req.param('name'));
    return ok(c, null);
  });
  api.post('/projects/:project/databases/:name/query', async (c) => {
    const { statements } = querySchema.parse(await jsonBody(c));
    const list: Statement[] = statements.map((s) => ({ sql: s.sql, ...(s.params && { params: s.params }) }));
    const results = await service.dbQuery(c.get('actor'), c.req.param('project'), c.req.param('name'), list);
    return ok(c, results.map((r) => ({ ...r, rows: jsonSafeRows(r.rows) })));
  });
  api.get('/projects/:project/databases/:name/schema', async (c) =>
    ok(c, await service.dbSchema(c.req.param('project'), c.req.param('name'))));
}

/** Every route runs machine authentication first, then the body limit; there is no unauthenticated route here. */
export function apiRoutes(deps: AppDeps): Hono<Env> {
  const api = new Hono<Env>();
  api.use('*', async (c, next) => {
    const machine = await machineFor(deps.config, c.req.header('authorization'));
    c.set('actor', actorFor(
      deps.config, machine, c.req.header('x-artifactory-account'),
      c.req.header('x-artifactory-hostname'), c.req.header('x-artifactory-directory'),
    ));
    await next();
  });
  api.use('*', limitBody);
  artifactRoutes(api, deps);
  databaseRoutes(api, deps);
  return api;
}
