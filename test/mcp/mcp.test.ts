import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createManagementApp, type AppDeps } from '../../src/http/management';
import { DESK_SECRET, LAPTOP_SECRET, testDeps } from '../http/helpers';

let deps: AppDeps;
let app: ReturnType<typeof createManagementApp>;
let client: Client | undefined;

beforeEach(async () => {
  deps = await testDeps();
  app = createManagementApp(deps);
});

afterEach(async () => {
  await client?.close();
  client = undefined;
});

/** Connects the SDK client to the in-process app; no port opens. */
async function connect(secret: string | null = LAPTOP_SECRET): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8787/mcp'), {
    fetch: async (url, init) => app.request(String(url), init),
    requestInit: { headers: secret === null ? {} : { authorization: `Bearer ${secret}` } },
  });
  const c = new Client({ name: 'test', version: '1.0.0' });
  await c.connect(transport);
  client = c;
  return c;
}

type ToolResult = { isError: boolean; text: string; data: any };

async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const c = client ?? (await connect());
  const result = await c.callTool({ name, arguments: args });
  const block = (result.content as { type: string; text: string }[])[0]!;
  expect(block.type).toBe('text');
  const isError = result.isError === true;
  return { isError, text: block.text, data: isError ? undefined : JSON.parse(block.text) };
}

const ACCOUNT = 'a@x.com';
const publishArgs = (extra: object = {}) => ({
  account: ACCOUNT, project: 'demo', create_project: true, title: 'T',
  files: [{ path: 'index.html', content: '<p>hi</p>' }], ...extra,
});

describe('connection', () => {
  test('lists the twelve tools', async () => {
    const { tools } = await (await connect()).listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'artifact_delete', 'artifact_edit', 'artifact_list', 'artifact_publish', 'artifact_read', 'artifact_versions',
      'database_create', 'database_drop', 'database_list', 'database_query', 'database_schema', 'project_list',
    ]);
    for (const tool of tools) {
      expect(tool.description).toBeTruthy();
      expect(tool.inputSchema.required).toContain('account');
    }
  });

  test('rejects a connection without the bearer secret', async () => {
    await expect(connect(null)).rejects.toThrow();
    await expect(connect('wrong'.repeat(8))).rejects.toThrow();
  });

  test('an unauthenticated request gets a 401 and never reaches tool code', async () => {
    const spy = vi.spyOn(deps.service, 'projects');
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'project_list', arguments: { account: ACCOUNT } } }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ success: false, data: null, error: expect.any(String) });
    expect(spy).not.toHaveBeenCalled();
  });

  test('/mcp responses carry security headers and no CORS header', async () => {
    await connect();
    const unauthenticated = await app.request('/mcp', { method: 'POST' });
    const authenticated = await app.request('/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${LAPTOP_SECRET}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    for (const res of [unauthenticated, authenticated]) {
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  test('a body over 64 MB is a 413 behind auth', async () => {
    const big = { 'content-type': 'application/json', 'content-length': String(65 * 1024 * 1024) };
    const anonymous = await app.request('/mcp', { method: 'POST', headers: big, body: '{}' });
    expect(anonymous.status).toBe(401);
    const res = await app.request('/mcp', {
      method: 'POST', headers: { ...big, authorization: `Bearer ${LAPTOP_SECRET}` }, body: '{}',
    });
    expect(res.status).toBe(413);
  });
});

describe('artifacts', () => {
  test('publish, edit, read round trip', async () => {
    const published = await call('artifact_publish', publishArgs({ hostname: 'h1', directory: '/work' }));
    expect(published.isError).toBe(false);
    const id = published.data.id;
    const edited = await call('artifact_edit', {
      account: ACCOUNT, artifact_id: id, path: 'index.html', base_version: 1, edits: [{ old_str: 'hi', new_str: 'yo' }],
    });
    expect(edited.isError).toBe(false);
    const read = await call('artifact_read', { account: ACCOUNT, artifact_id: id, paths: ['index.html'] });
    expect(read.data.contents['index.html']).toBe('<p>yo</p>');
    expect(read.data.currentVersion).toBe(2);
    const versions = await call('artifact_versions', { account: ACCOUNT, artifact_id: id });
    expect(versions.data.versions.map((v: any) => v.number).sort()).toEqual([1, 2]);
    const first = versions.data.versions.find((v: any) => v.number === 1);
    expect(first).toMatchObject({ account: ACCOUNT, machine: 'laptop', hostname: 'h1', directory: '/work' });
    const old = await call('artifact_read', { account: ACCOUNT, artifact_id: id, version: 1, paths: ['index.html'] });
    expect(old.data.contents['index.html']).toBe('<p>hi</p>');
  });

  test('a stale base_version returns isError naming the current version', async () => {
    const { data } = await call('artifact_publish', publishArgs());
    const update = { account: ACCOUNT, project: 'demo', artifact_id: data.id, base_version: 1, files: [{ path: 'index.html', content: 'v2' }] };
    expect((await call('artifact_publish', update)).isError).toBe(false);
    const stale = await call('artifact_publish', update);
    expect(stale.isError).toBe(true);
    expect(stale.text).toContain('version 2');
  });

  test('an unlisted account returns isError', async () => {
    const res = await call('artifact_publish', publishArgs({ account: 'z@x.com' }));
    expect(res.isError).toBe(true);
    expect(res.text).toContain('not allowed');
    expect((await call('project_list', { account: 'z@x.com' })).isError).toBe(true);
  });

  test('publish without account fails validation', async () => {
    const { account: _, ...args } = publishArgs();
    const res = await call('artifact_publish', args);
    expect(res.isError).toBe(true);
    expect(res.text).toContain('account');
    expect((await call('artifact_list', {})).isError).toBe(true);
  });

  test('an unknown argument is rejected by name', async () => {
    const res = await call('artifact_publish', publishArgs({ baseVersion: 3 }));
    expect(res.isError).toBe(true);
    expect(res.text).toContain('baseVersion');
    const read = await call('artifact_list', { account: ACCOUNT, hostname: 'h1' });
    expect(read.isError).toBe(true);
    expect(read.text).toContain('hostname');
  });

  test('decodes base64 content and rejects invalid base64', async () => {
    const b64 = Buffer.from('<b>x</b>').toString('base64');
    const { data } = await call('artifact_publish', publishArgs({ files: [{ path: 'index.html', content: b64, encoding: 'base64' }] }));
    const read = await call('artifact_read', { account: ACCOUNT, artifact_id: data.id, paths: ['index.html'] });
    expect(read.data.contents['index.html']).toBe('<b>x</b>');
    const bad = await call('artifact_publish', publishArgs({ files: [{ path: 'index.html', content: '!!!', encoding: 'base64' }] }));
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('base64');
  });

  test('content null removes a file', async () => {
    const files = [{ path: 'index.html', content: 'x' }, { path: 'a.txt', content: 'y' }];
    const { data } = await call('artifact_publish', publishArgs({ files }));
    const res = await call('artifact_publish', {
      account: ACCOUNT, project: 'demo', artifact_id: data.id, base_version: 1, files: [{ path: 'a.txt', content: null }],
    });
    expect(res.data.files.map((f: any) => f.path)).toEqual(['index.html']);
  });

  test('publish to an unknown project returns isError listing projects', async () => {
    await call('artifact_publish', publishArgs());
    const res = await call('artifact_publish', publishArgs({ project: 'other', create_project: false }));
    expect(res.isError).toBe(true);
    expect(res.text).toContain('demo');
  });

  test('results include the content URL', async () => {
    const { data } = await call('artifact_publish', publishArgs());
    const url = `http://127.0.0.1:8788/a/${data.id}/`;
    expect(data.url).toBe(url);
    expect((await call('artifact_read', { account: ACCOUNT, artifact_id: data.id })).data.url).toBe(url);
    expect((await call('artifact_list', { account: ACCOUNT, project: 'demo' })).data.artifacts[0].url).toBe(url);
    expect((await call('artifact_versions', { account: ACCOUNT, artifact_id: data.id })).data.url).toBe(url);
  });

  test('artifact_list searches, filters, and pages', async () => {
    const list = (args: object) => call('artifact_list', { account: ACCOUNT, ...args });
    const titles = (res: ToolResult) => res.data.artifacts.map((a: any) => a.title);
    await call('artifact_publish', publishArgs({ title: 'Load test' }));
    await call('artifact_publish', publishArgs({ title: 'Roadmap', account: 'b@x.com' }));
    expect(titles(await list({ q: 'load' }))).toEqual(['Load test']);
    expect(titles(await list({ author: 'b@x.com' }))).toEqual(['Roadmap']);
    expect(titles(await list({ updated_since: '2100-01-01' }))).toEqual([]);
    expect(titles(await list({ updated_before: '2100-01-01T00:00:00+02:00' }))).toHaveLength(2);
    const one = await list({ limit: 1 });
    const two = await list({ limit: 1, cursor: one.data.nextCursor });
    expect([...titles(one), ...titles(two)].sort()).toEqual(['Load test', 'Roadmap']);
    expect(two.data.nextCursor).toBeNull();
    for (const bad of [{ limit: 0 }, { limit: 201 }, { cursor: 'nope' }, { updated_since: 'yesterday' }, { updated_before: '2026-02-30' },
      { updated_since: '9999-12-31T23:00:00-05:00' }, { author: '' }, { author: 'a'.repeat(321) }]) {
      expect((await list(bad)).isError).toBe(true);
    }
  });

  test('lists projects with the desk secret and deletes an artifact', async () => {
    await connect(DESK_SECRET);
    const { data } = await call('artifact_publish', publishArgs());
    expect(data.lastAuthor.machine).toBe('desk');
    expect((await call('project_list', { account: ACCOUNT })).data[0].slug).toBe('demo');
    expect((await call('artifact_delete', { account: ACCOUNT, artifact_id: data.id })).isError).toBe(false);
    const gone = await call('artifact_read', { account: ACCOUNT, artifact_id: data.id });
    expect(gone.isError).toBe(true);
    expect(gone.text).toContain('does not exist');
  });
});

describe('databases', () => {
  const db = { account: ACCOUNT, project: 'demo', name: 'notes' };

  test('database create, query, schema round trip', async () => {
    await call('artifact_publish', publishArgs());
    expect((await call('database_create', db)).data.name).toBe('notes');
    expect((await call('database_list', { account: ACCOUNT, project: 'demo' })).data.map((d: any) => d.name)).toEqual(['notes']);
    const q = await call('database_query', { ...db, statements: [
      { sql: 'CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT, b BLOB)' },
      { sql: 'INSERT INTO t (v, b) VALUES (?, X\'00FF\')', params: ['a'] },
      { sql: 'SELECT v, b FROM t' },
    ] });
    expect(q.isError).toBe(false);
    expect(q.data[2].rows).toEqual([['a', 'AP8=']]);
    const schema = await call('database_schema', db);
    expect(schema.data[0].name).toBe('t');
    expect((await call('database_drop', db)).isError).toBe(false);
    expect((await call('database_schema', db)).isError).toBe(true);
  });
});

describe('errors', () => {
  test('an unexpected error returns Internal error and logs only its name', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    deps.service.projects = async () => { throw new Error('secret db path /var/x'); };
    const res = await call('project_list', { account: ACCOUNT });
    expect(res.isError).toBe(true);
    expect(res.text).toBe('Internal error');
    expect(spy).toHaveBeenCalled();
    expect(JSON.stringify(spy.mock.calls)).not.toContain('/var/x');
    spy.mockRestore();
  });
});
