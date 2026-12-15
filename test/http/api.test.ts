import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createManagementApp, type AppDeps } from '../../src/http/management';
import { DESK_SECRET, LAPTOP_SECRET, testDeps } from './helpers';

let deps: AppDeps;
let app: ReturnType<typeof createManagementApp>;

beforeEach(async () => {
  deps = await testDeps();
  app = createManagementApp(deps);
});

const headers = (extra: Record<string, string> = {}) => ({
  authorization: `Bearer ${LAPTOP_SECRET}`, 'x-artifactory-account': 'a@x.com', ...extra,
});
const json = (body: unknown, extra: Record<string, string> = {}) => ({
  method: 'POST', headers: headers({ 'content-type': 'application/json', ...extra }), body: JSON.stringify(body),
});
const b64 = (s: string) => Buffer.from(s).toString('base64');
const publishBody = (extra: object = {}) => ({
  project: 'demo', create_project: true, title: 'T',
  files: [{ path: 'index.html', content: '<p>hi</p>' }], ...extra,
});
async function body(res: Response) { return (await res.json()) as any; }

describe('authentication', () => {
  test('rejects a request with no bearer secret', async () => {
    const res = await app.request('/api/projects', { headers: { 'x-artifactory-account': 'a@x.com' } });
    expect(res.status).toBe(401);
    expect(await body(res)).toEqual({ success: false, data: null, error: expect.any(String) });
  });
  test('rejects a wrong secret with the same body as a missing one', async () => {
    const missing = await app.request('/api/projects', { headers: { 'x-artifactory-account': 'a@x.com' } });
    const wrong = await app.request('/api/projects', { headers: headers({ authorization: 'Bearer nope' }) });
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toBe(await missing.text());
  });
  test('rejects a missing account header', async () => {
    const res = await app.request('/api/projects', { headers: { authorization: `Bearer ${LAPTOP_SECRET}` } });
    expect(res.status).toBe(401);
  });
  test('rejects an account not in ALLOWED_ACCOUNTS', async () => {
    const res = await app.request('/api/projects', { headers: headers({ 'x-artifactory-account': 'z@x.com' }) });
    expect(res.status).toBe(403);
    expect(JSON.stringify(await body(res))).not.toContain('z@x.com');
  });
  test('no route under /api skips auth', async () => {
    expect((await app.request('/api/nothing')).status).toBe(401);
  });
});

describe('artifacts', () => {
  test('publishes and reads back through JSON', async () => {
    const res = await app.request('/api/artifacts', json(publishBody(), { 'x-artifactory-hostname': 'h1' }));
    expect(res.status).toBe(200);
    const { data } = await body(res);
    expect(data.url).toContain(`/a/${data.id}/`);
    const read = await body(await app.request(`/api/artifacts/${data.id}?paths=index.html`, { headers: headers() }));
    expect(read.data.contents['index.html']).toBe('<p>hi</p>');
    expect(read.data.lastAuthor).toEqual({ account: 'a@x.com', machine: 'laptop' });
    const versions = await body(await app.request(`/api/artifacts/${data.id}/versions`, { headers: headers() }));
    expect(versions.data[0]).toMatchObject({ account: 'a@x.com', machine: 'laptop', hostname: 'h1' });
  });
  test('decodes base64 file content', async () => {
    const res = await app.request('/api/artifacts', json(publishBody({
      files: [{ path: 'index.html', content: b64('<b>x</b>'), encoding: 'base64' }],
    })));
    const { data } = await body(res);
    const read = await body(await app.request(`/api/artifacts/${data.id}?paths=index.html`, { headers: headers() }));
    expect(read.data.contents['index.html']).toBe('<b>x</b>');
  });
  test('rejects invalid base64 with 400', async () => {
    const res = await app.request('/api/artifacts', json(publishBody({
      files: [{ path: 'index.html', content: '!!!', encoding: 'base64' }],
    })));
    expect(res.status).toBe(400);
  });
  test('a body that fails validation names the field', async () => {
    const res = await app.request('/api/artifacts', json({ title: 'T', files: [] }));
    expect(res.status).toBe(400);
    expect((await body(res)).error).toContain('project');
  });
  test('publishes a binary file through multipart upload', async () => {
    const form = new FormData();
    form.set('meta', JSON.stringify({ project: 'demo', create_project: true, title: 'T' }));
    form.set('index.html', new Blob(['<p>x</p>'], { type: 'text/html' }), 'index.html');
    form.set('img.png', new Blob([new Uint8Array([0, 255, 1, 2])]), 'img.png');
    const res = await app.request('/api/artifacts/upload', { method: 'POST', headers: headers(), body: form });
    expect(res.status).toBe(200);
    const { data } = await body(res);
    expect(data.files.map((f: any) => f.path).sort()).toEqual(['img.png', 'index.html']);
    expect(data.files.find((f: any) => f.path === 'img.png').size).toBe(4);
  });
  test('multipart without meta is a 400', async () => {
    const form = new FormData();
    form.set('index.html', new Blob(['x']), 'index.html');
    const res = await app.request('/api/artifacts/upload', { method: 'POST', headers: headers(), body: form });
    expect(res.status).toBe(400);
  });
  test('a stale base_version returns 409 naming the current version', async () => {
    const { data } = await body(await app.request('/api/artifacts', json(publishBody())));
    const update = { project: 'demo', artifact_id: data.id, base_version: 1, files: [{ path: 'index.html', content: 'v2' }] };
    expect((await app.request('/api/artifacts', json(update))).status).toBe(200);
    const stale = await app.request('/api/artifacts', json(update));
    expect(stale.status).toBe(409);
    expect((await body(stale)).error).toContain('version 2');
  });
  test('edits a file', async () => {
    const { data } = await body(await app.request('/api/artifacts', json(publishBody())));
    const res = await app.request(`/api/artifacts/${data.id}/edit`, json({
      path: 'index.html', base_version: 1, edits: [{ old_str: 'hi', new_str: 'yo' }],
    }));
    expect(res.status).toBe(200);
    const read = await body(await app.request(`/api/artifacts/${data.id}?paths=index.html`, { headers: headers() }));
    expect(read.data.contents['index.html']).toBe('<p>yo</p>');
  });
  test('lists, and deletes', async () => {
    const { data } = await body(await app.request('/api/artifacts', json(publishBody())));
    const list = await body(await app.request('/api/artifacts?project=demo', { headers: headers() }));
    expect(list.data.artifacts).toHaveLength(1);
    expect(list.data.artifacts[0]).not.toHaveProperty('files');
    expect(list.data.artifacts[0].lastAuthor).toEqual({ account: 'a@x.com', machine: 'laptop' });
    const del = await app.request(`/api/artifacts/${data.id}`, { method: 'DELETE', headers: headers() });
    expect(del.status).toBe(200);
    expect((await app.request(`/api/artifacts/${data.id}`, { headers: headers() })).status).toBe(404);
  });
  test('an unknown artifact returns 404', async () => {
    const res = await app.request('/api/artifacts/nope', { headers: headers() });
    expect(res.status).toBe(404);
  });
  test('lists artifacts with search, filters, and pages', async () => {
    const list = async (query: string) => {
      const res = await app.request(`/api/artifacts${query}`, { headers: headers() });
      return { status: res.status, ...(await body(res)) };
    };
    const titles = (res: any) => res.data.artifacts.map((a: any) => a.title);
    await app.request('/api/artifacts', json(publishBody({ title: 'Load test' })));
    await app.request('/api/artifacts', json(publishBody({ title: 'Roadmap', project: 'other' }), { 'x-artifactory-account': 'b@x.com' }));
    expect(titles(await list('')).sort()).toEqual(['Load test', 'Roadmap']);
    expect(titles(await list('?q=LOAD'))).toEqual(['Load test']);
    expect(titles(await list('?project=other'))).toEqual(['Roadmap']);
    expect(titles(await list('?author=b@x.com'))).toEqual(['Roadmap']);
    expect(titles(await list('?updated_since=2026-01-03'))).toEqual([]);
    expect(titles(await list('?updated_since=2026-01-02&updated_before=2026-01-03'))).toHaveLength(2);
    const one = await list('?limit=1');
    const two = await list(`?limit=1&cursor=${encodeURIComponent(one.data.nextCursor)}`);
    expect([...titles(one), ...titles(two)].sort()).toEqual(['Load test', 'Roadmap']);
    expect(two.data.nextCursor).toBeNull();
    for (const bad of ['?limit=0', '?limit=201', '?limit=abc', '?limit=', '?cursor=nope', '?updated_since=yesterday', '?serach=x',
      '?project=', '?author=', '?cursor=', `?author=${'a'.repeat(321)}`, `?project=${'p'.repeat(64)}`,
      `?cursor=2026-01-01T00:00:00.000Z_${'x'.repeat(300)}`, `?q=${'w+'.repeat(11)}`,
      `?updated_since=${encodeURIComponent('9999-12-31T23:00:00-05:00')}`]) {
      expect((await list(bad)).status, bad).toBe(400);
    }
  });
  test('a non-numeric version is a 400', async () => {
    const res = await app.request('/api/artifacts/x?version=abc', { headers: headers() });
    expect(res.status).toBe(400);
  });
});

describe('databases', () => {
  test('creates a database, writes, queries, and reads the schema', async () => {
    await app.request('/api/artifacts', json(publishBody()));
    const db = '/api/projects/demo/databases';
    expect((await app.request(db, json({ name: 'notes' }))).status).toBe(200);
    const list = await body(await app.request(db, { headers: headers() }));
    expect(list.data.map((d: any) => d.name)).toEqual(['notes']);
    const q = await app.request(`${db}/notes/query`, json({ statements: [
      { sql: 'CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)' },
      { sql: 'INSERT INTO t (v) VALUES (?)', params: ['a'] },
      { sql: 'SELECT v FROM t' },
    ] }));
    expect(q.status).toBe(200);
    expect((await body(q)).data[2].rows).toEqual([['a']]);
    const schema = await body(await app.request(`${db}/notes/schema`, { headers: headers() }));
    expect(schema.data[0].name).toBe('t');
    expect((await app.request(`${db}/notes`, { method: 'DELETE', headers: headers() })).status).toBe(200);
  });
  test('a query returns BLOB values as base64 strings', async () => {
    await app.request('/api/artifacts', json(publishBody()));
    const db = '/api/projects/demo/databases';
    await app.request(db, json({ name: 'bin' }));
    const q = await app.request(`${db}/bin/query`, json({ statements: [{ sql: "SELECT x'00ff10' AS b" }] }));
    expect(q.status).toBe(200);
    expect((await body(q)).data[0].rows).toEqual([[Buffer.from([0, 255, 16]).toString('base64')]]);
  });
  test('lists projects', async () => {
    await app.request('/api/artifacts', json(publishBody()));
    const res = await body(await app.request('/api/projects', { headers: headers({ authorization: `Bearer ${DESK_SECRET}` }) }));
    expect(res.data[0].slug).toBe('demo');
  });
});

describe('errors and headers', () => {
  test('an unexpected error returns 500 without internals', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    deps.service.projects = async () => { throw new Error('secret db path /var/x'); };
    const res = await app.request('/api/projects', { headers: headers() });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toContain('Internal error');
    expect(text).not.toContain('/var/x');
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
  test('every response carries security headers and no CORS header', async () => {
    const paths = ['/api/projects', '/api/artifacts/nope', '/nowhere', '/api/projects/x/databases/y/schema'];
    for (const path of paths) {
      for (const h of [headers(), {}]) {
        const res = await app.request(path, { headers: h });
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
        expect(res.headers.get('access-control-allow-origin')).toBeNull();
      }
    }
  });
});

describe('hardening', () => {
  test('the desk secret yields machine desk', async () => {
    const res = await app.request('/api/artifacts', {
      ...json(publishBody()), headers: headers({ authorization: `Bearer ${DESK_SECRET}`, 'content-type': 'application/json' }),
    });
    expect((await body(res)).data.lastAuthor.machine).toBe('desk');
  });
  test('content null removes a file through the JSON route', async () => {
    const files = [{ path: 'index.html', content: 'x' }, { path: 'a.txt', content: 'y' }];
    const { data } = await body(await app.request('/api/artifacts', json(publishBody({ files }))));
    const res = await app.request('/api/artifacts', json({
      project: 'demo', artifact_id: data.id, base_version: 1, files: [{ path: 'a.txt', content: null }],
    }));
    expect((await body(res)).data.files.map((f: any) => f.path)).toEqual(['index.html']);
  });
  test('HEAD and OPTIONS without a secret get 401', async () => {
    for (const method of ['HEAD', 'OPTIONS', 'GET']) {
      expect((await app.request('/api/projects', { method })).status).toBe(401);
    }
  });
  test('an unknown field is a 400 naming the field', async () => {
    const res = await app.request('/api/artifacts', json(publishBody({ baseVersion: 3 })));
    expect(res.status).toBe(400);
    expect((await body(res)).error).toContain('baseVersion');
  });
  test('version must be a positive safe integer', async () => {
    for (const v of ['0', '-1', '1.5', '99999999999999999999']) {
      expect((await app.request(`/api/artifacts/x?version=${v}`, { headers: headers() })).status).toBe(400);
    }
  });
  test('rejects control characters and long values in hostname and directory headers', async () => {
    const bad: Record<string, string>[] = [{ 'x-artifactory-hostname': 'h\u0001' }, { 'x-artifactory-hostname': 'h'.repeat(256) },
      { 'x-artifactory-directory': 'd'.repeat(1025) }, { 'x-artifactory-directory': 'a\u007fb' }];
    for (const extra of bad) {
      const res = await app.request('/api/projects', { headers: headers(extra) });
      expect(res.status).toBe(400);
    }
  });
  test('trims hostname and directory', async () => {
    await app.request('/api/artifacts', json(publishBody(), { 'x-artifactory-hostname': '  h1  ' }));
    const list = await body(await app.request('/api/artifacts', { headers: headers() }));
    const v = await body(await app.request(`/api/artifacts/${list.data.artifacts[0].id}/versions`, { headers: headers() }));
    expect(v.data[0].hostname).toBe('h1');
  });
  test('an HTTPException keeps its status', async () => {
    const res = await app.request('/api/artifacts', {
      method: 'POST', headers: headers({ 'content-type': 'application/json', 'content-length': String(65 * 1024 * 1024) }),
      body: '{}',
    });
    expect(res.status).toBe(413);
    expect(await body(res)).toEqual({ success: false, data: null, error: expect.any(String) });
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
  test.each([
    ['an edit', '/api/artifacts/x/edit'],
    ['a database query', '/api/projects/demo/databases/d/query'],
    ['a database create', '/api/projects/demo/databases'],
  ])('%s body over 64 MB is a 413', async (_name, path) => {
    const res = await app.request(path, {
      method: 'POST', headers: headers({ 'content-type': 'application/json', 'content-length': String(65 * 1024 * 1024) }),
      body: '{}',
    });
    expect(res.status).toBe(413);
  });
  test('the body limit runs behind auth: an oversized body without a secret is a 401', async () => {
    const res = await app.request('/api/artifacts/x/edit', {
      method: 'POST', headers: { 'content-type': 'application/json', 'content-length': String(65 * 1024 * 1024) }, body: '{}',
    });
    expect(res.status).toBe(401);
  });
  test.each([
    ['title', { title: 't'.repeat(201) }],
    ['description', { description: 'd'.repeat(2001) }],
    ['label', { label: 'l'.repeat(101) }],
  ])('rejects a %s over its length limit', async (_field, extra) => {
    const res = await app.request('/api/artifacts', json(publishBody(extra)));
    expect(res.status).toBe(400);
  });
  test('accepts a title, description, and label at their length limits', async () => {
    const res = await app.request('/api/artifacts', json(publishBody({
      title: 't'.repeat(200), description: 'd'.repeat(2000), label: 'l'.repeat(100),
    })));
    expect(res.status).toBe(200);
  });
  test('a 500 response carries the security headers', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    deps.service.projects = async () => { throw new Error('boom'); };
    const res = await app.request('/api/projects', { headers: headers() });
    expect(res.status).toBe(500);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    spy.mockRestore();
  });
});
