import { createMcpHandler, McpServer, type CallToolResult, type StandardSchemaWithJSON, type ToolAnnotations } from '@modelcontextprotocol/server';
import { Hono, type Env } from 'hono';
import { z } from 'zod';
import { artifactUrl } from '../core/artifacts';
import { AuthError, ConflictError, NotFoundError, ValidationError } from '../core/errors';
import type { Actor } from '../core/types';
import { limitBody, MAX_REQUEST_BYTES } from '../http/api';
import {
  createDbSchema, decodeFiles, editSchema, listFields, publishSchema, querySchema, toEditInput, toListInput, toPublishInput,
} from '../http/api-schemas';
import { jsonSafeRows } from '../http/json-rows';
import { actorFor, machineFor } from '../http/machine-auth';
import type { AppDeps } from '../http/management';

// eslint-disable-next-line no-control-regex
const NO_CONTROL_CHARS = /^[^\u0000-\u001f\u007f-\u009f]*$/;

const account = z.string().trim().min(1)
  .describe('Account you act for, such as you@example.com. The server must allow it.');
const writerFields = {
  account,
  hostname: z.string().max(255).regex(NO_CONTROL_CHARS, 'must not contain control characters').optional()
    .describe('Hostname of the machine you run on; recorded with the change.'),
  directory: z.string().max(1024).regex(NO_CONTROL_CHARS, 'must not contain control characters').optional()
    .describe('Working directory you run in; recorded with the change.'),
};
const artifactId = z.string().describe('Artifact ID, as returned by artifact_publish or artifact_list.');
const projectSlug = z.string().describe('Project slug.');
const dbName = z.string().describe('Database name.');

const READ_ONLY: ToolAnnotations = { readOnlyHint: true };
const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true };

type ToolArgs = { account: string; hostname?: string; directory?: string };
type ToolContext = { deps: AppDeps; machine: string };
type ToolSpec<S extends z.ZodObject> = {
  description: string;
  schema: S;
  annotations?: ToolAnnotations;
  run: (args: z.output<S>, actor: Actor) => Promise<unknown>;
};

function textResult(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}

function errorResult(tool: string, err: unknown): CallToolResult {
  // AuthError covers ForbiddenError, its subclass.
  const known = [ValidationError, NotFoundError, ConflictError, AuthError].some((E) => err instanceof E);
  if (!known) {
    // Log the error's name and code only: the message may hold SQL, paths, or argument values.
    const { name, code } = (err ?? {}) as { name?: unknown; code?: unknown };
    console.error('MCP tool failed:', { tool, name, code });
  }
  const text = known ? (err as Error).message : 'Internal error';
  return { content: [{ type: 'text', text }], isError: true };
}

function register<S extends z.ZodObject>(server: McpServer, ctx: ToolContext, name: string, spec: ToolSpec<S>): void {
  const { description, schema, annotations } = spec;
  const inputSchema: StandardSchemaWithJSON = schema;
  server.registerTool(name, { description, inputSchema, ...(annotations && { annotations }) }, async (args) => {
    try {
      const a = args as z.output<S> & ToolArgs;
      const actor = actorFor(ctx.deps.config, ctx.machine, a.account, a.hostname, a.directory);
      return textResult(await spec.run(a, actor));
    } catch (err) {
      return errorResult(name, err);
    }
  });
}

function artifactWriteTools(server: McpServer, ctx: ToolContext): void {
  const { service } = ctx.deps;
  register(server, ctx, 'artifact_publish', {
    description: 'Create an artifact, or publish a new version of one, from a set of files; the result includes its url. '
      + 'To update an existing artifact pass artifact_id and base_version (the version you last read); a conflict error '
      + 'means someone published since, so read the current version, merge your changes, and publish again.',
    schema: publishSchema.extend(writerFields),
    run: (a, actor) => service.publish(actor, toPublishInput(a, decodeFiles(a.files))),
  });
  register(server, ctx, 'artifact_edit', {
    description: 'Replace exact text in one file of an artifact and publish the result as a new version. '
      + 'Use it for small changes instead of republishing every file; a conflict means read the current version and retry.',
    schema: editSchema.extend({ artifact_id: artifactId, ...writerFields }),
    run: (a, actor) => service.edit(actor, toEditInput(a.artifact_id, a)),
  });
  register(server, ctx, 'artifact_delete', {
    description: 'Delete an artifact and all its versions permanently. Use it only when asked to remove an artifact.',
    schema: z.strictObject({ artifact_id: artifactId, ...writerFields }),
    annotations: DESTRUCTIVE,
    run: async (a, actor) => {
      await service.remove(actor, a.artifact_id);
      return { deleted: a.artifact_id };
    },
  });
}

function artifactReadTools(server: McpServer, ctx: ToolContext): void {
  const { service, config } = ctx.deps;
  register(server, ctx, 'artifact_read', {
    description: 'Read an artifact\'s metadata, url, and file list, plus the text of the files named in paths. '
      + 'Use it before editing or updating an artifact.',
    schema: z.strictObject({
      account, artifact_id: artifactId,
      version: z.number().int().positive().optional().describe('Version to read; defaults to the current version.'),
      paths: z.array(z.string()).optional().describe('Files whose text to return, such as ["index.html"].'),
    }),
    annotations: READ_ONLY,
    run: (a) => service.read(a.artifact_id, {
      ...(a.version !== undefined && { version: a.version }), ...(a.paths && { paths: a.paths }),
    }),
  });
  register(server, ctx, 'artifact_list', {
    description: 'List or search artifacts, most recently updated first, with their urls, current versions, and last authors. '
      + 'Filters combine: project, words (q), author, and update time. Returns { artifacts, nextCursor }; while nextCursor is '
      + 'not null, pass it as cursor to get the next page. File lists are left out; artifact_read returns them.',
    schema: z.strictObject({ account, ...listFields }),
    annotations: READ_ONLY,
    run: (a) => service.list(toListInput(a)),
  });
  register(server, ctx, 'artifact_versions', {
    description: 'List every version of an artifact with who published it, from where, and when.',
    schema: z.strictObject({ account, artifact_id: artifactId }),
    annotations: READ_ONLY,
    run: async (a) => {
      const versions = await service.versions(a.artifact_id);
      if (versions.length === 0) throw new NotFoundError(`Artifact "${a.artifact_id}" does not exist.`);
      return { artifactId: a.artifact_id, url: artifactUrl(config.contentUrl, a.artifact_id), versions };
    },
  });
  register(server, ctx, 'project_list', {
    description: 'List the projects on this server. Use it to find the project slug for publishing or for a database.',
    schema: z.strictObject({ account }),
    annotations: READ_ONLY,
    run: () => service.projects(),
  });
}

function databaseTools(server: McpServer, ctx: ToolContext): void {
  const { service } = ctx.deps;
  register(server, ctx, 'database_create', {
    description: 'Create an empty SQLite database in a project. Any artifact page on the server, in any project, can query it.',
    schema: createDbSchema.extend({ project: projectSlug, ...writerFields }),
    run: (a, actor) => service.dbCreate(actor, a.project, a.name),
  });
  register(server, ctx, 'database_drop', {
    description: 'Delete a database and all its data permanently. Use it only when asked to remove a database.',
    schema: z.strictObject({ project: projectSlug, name: dbName, ...writerFields }),
    annotations: DESTRUCTIVE,
    run: async (a, actor) => {
      await service.dbDrop(actor, a.project, a.name);
      return { dropped: a.name };
    },
  });
  register(server, ctx, 'database_list', {
    description: 'List the databases in a project.',
    schema: z.strictObject({ account, project: projectSlug }),
    annotations: READ_ONLY,
    run: (a) => service.dbList(a.project),
  });
  register(server, ctx, 'database_query', {
    description: 'Run SQL statements against a project database, in order and in one transaction; BLOB values come back as base64. '
      + 'Only positional ? parameters are supported, and each statement must start with SELECT, INSERT, UPDATE, DELETE, '
      + 'REPLACE, WITH, VALUES, CREATE, DROP, or ALTER.',
    schema: querySchema.extend({ project: projectSlug, name: dbName, ...writerFields }),
    run: async (a, actor) => {
      const statements = a.statements.map((s) => ({ sql: s.sql, ...(s.params && { params: s.params }) }));
      const results = await service.dbQuery(actor, a.project, a.name, statements);
      return results.map((r) => ({ ...r, rows: jsonSafeRows(r.rows) }));
    },
  });
  register(server, ctx, 'database_schema', {
    description: 'Show the tables, columns, and indexes of a project database. Use it before writing queries.',
    schema: z.strictObject({ account, project: projectSlug, name: dbName }),
    annotations: READ_ONLY,
    run: (a) => service.dbSchema(a.project, a.name),
  });
}

/** Builds a fresh server for one request, acting as `machine`, the name the bearer secret resolved to. */
export function buildMcpServer(deps: AppDeps, machine: string): McpServer {
  const server = new McpServer({ name: 'artifactory', version: '0.1.0' });
  const ctx = { deps, machine };
  artifactWriteTools(server, ctx);
  artifactReadTools(server, ctx);
  databaseTools(server, ctx);
  return server;
}

/**
 * Serves MCP at /mcp, statelessly: each request gets a fresh server. The bearer machine secret is checked
 * before the request reaches the MCP handler, then the 64 MB body limit applies.
 */
export function mountMcp<E extends Env>(app: Hono<E>, deps: AppDeps): void {
  const handler = createMcpHandler(({ authInfo }) => {
    if (!authInfo) throw new Error('The MCP handler ran without a machine.');
    return buildMcpServer(deps, authInfo.clientId);
  }, { maxRequestBodySize: MAX_REQUEST_BYTES });
  const mcp = new Hono<{ Variables: { machine: string } }>();
  mcp.use('*', async (c, next) => {
    c.set('machine', await machineFor(deps.config, c.req.header('authorization')));
    await next();
  });
  mcp.use('*', limitBody);
  // authInfo carries the machine name, not the secret, into the per-request server.
  mcp.all('/', (c) => handler.fetch(c.req.raw, { authInfo: { token: '', clientId: c.get('machine'), scopes: [] } }));
  app.route('/mcp', mcp);
}
