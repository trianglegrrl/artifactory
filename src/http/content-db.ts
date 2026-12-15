import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { ValidationError } from '../core/errors';
import type { Actor } from '../core/types';
import { requireDbViewer, type ContentEnv } from './content-auth';
import type { AppDeps } from './management';
import { fail, ok } from './respond';
import { requireSameOrigin } from './session';

const MAX_QUERY_BYTES = 1024 * 1024;

const pageQuerySchema = z.strictObject({
  sql: z.string(),
  params: z.array(z.unknown()).optional(),
  artifact_id: z.string().regex(/^[a-z0-9]{12}$/, 'must be 12 characters of a-z and 0-9'),
});

async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new ValidationError('The request body must be valid JSON.');
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Returns rows with each BLOB value as a standard base64 string, so the result serializes as JSON. */
function jsonSafeRows(rows: unknown[][]): unknown[][] {
  return rows.map((row) => row.map((value) => (value instanceof Uint8Array ? toBase64(value) : value)));
}

/**
 * The artifact id in the body is advisory: any page on this origin can send any id. It must still
 * name an existing artifact of `project`, so the audit log never points at a foreign or missing one.
 */
async function checkArtifact(deps: AppDeps, project: string, artifactId: string): Promise<void> {
  const artifact = await deps.meta.getArtifact(artifactId);
  if (!artifact || artifact.project !== project) {
    throw new ValidationError(`Artifact "${artifactId}" is not in project "${project}".`);
  }
}

/** requireSameOrigin, answering its 403 with the REST envelope the page script reads. */
function sameOriginEnvelope(origin: string): MiddlewareHandler {
  const check = requireSameOrigin(origin);
  return async (c, next) => {
    const refused = await check(c, next);
    if (refused) return fail(c, 403, 'This request must come from an artifact page on this origin.');
  };
}

/** Routes under /p: one-statement queries and schema reads from artifact pages. */
export function contentDbRoutes(deps: AppDeps): Hono<ContentEnv> {
  const { service, config } = deps;
  const db = new Hono<ContentEnv>();
  db.use('*', requireDbViewer(deps));
  db.use('*', sameOriginEnvelope(config.contentUrl));
  db.post(
    '/:project/db/:name/query',
    bodyLimit({ maxSize: MAX_QUERY_BYTES, onError: (c) => fail(c, 413, 'The request body is larger than 1 MB.') }),
    async (c) => {
      const project = c.req.param('project');
      const body = pageQuerySchema.parse(await jsonBody(c));
      await checkArtifact(deps, project, body.artifact_id);
      const actor: Actor = { account: c.var.email, machine: 'page', artifactId: body.artifact_id };
      const statement = { sql: body.sql, ...(body.params && { params: body.params }) };
      const [result] = await service.dbQuery(actor, project, c.req.param('name'), [statement]);
      if (!result) throw new Error('The database returned no result for the statement.');
      const { columns, rows, rowsWritten, truncated } = result;
      return ok(c, { columns, rows: jsonSafeRows(rows), rowsWritten, truncated });
    },
  );
  db.get('/:project/db/:name/schema', async (c) => ok(c, await service.dbSchema(c.req.param('project'), c.req.param('name'))));
  return db;
}
