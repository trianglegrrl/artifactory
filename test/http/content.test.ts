import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createContentApp } from '../../src/http/content';
import type { AppDeps } from '../../src/http/management';
import { contentPolicy, pageScript } from '../../src/http/page-script';
import { sign } from '../../src/http/tokens';
import type { FileInput } from '../../src/core/service';
import { testDeps } from './helpers';

const BASE = 'http://localhost:8787';
const CONTENT = 'http://127.0.0.1:8788';
const SEVEN_DAYS = 7 * 24 * 60 * 60;
const ACTOR = { account: 'a@x.com', machine: 'laptop' };
const utf8 = (s: string) => new TextEncoder().encode(s);

let deps: AppDeps;
let app: ReturnType<typeof createContentApp>;

beforeEach(async () => {
  deps = await testDeps();
  app = createContentApp(deps);
});

async function publish(files: FileInput[], project = 'demo') {
  return deps.service.publish(ACTOR, { project, createProject: true, title: 'T', files });
}

const page = (html = '<html><head><title>x</title></head><body>hi</body></html>') =>
  publish([{ path: 'index.html', content: utf8(html) }]);

async function contentCookie(email = 'a@x.com', purpose: 'content' | 'session' = 'content') {
  return `artifactory_content=${await sign(deps.config.sessionSecret, purpose, { email }, SEVEN_DAYS, deps.now())}`;
}

const handoffCode = (payload: object, ttl = 60, now = deps.now()) =>
  sign(deps.config.sessionSecret, 'handoff', payload, ttl, now);

async function get(path: string, init: RequestInit = {}) {
  return app.request(path, { ...init, headers: { cookie: await contentCookie(), ...(init.headers ?? {}) } });
}

async function query(project: string, db: string, payload: object, extra: Record<string, string> = {}) {
  return app.request(`/p/${project}/db/${db}/query`, {
    method: 'POST',
    headers: { cookie: await contentCookie(), origin: CONTENT, 'content-type': 'application/json', ...extra },
    body: JSON.stringify(payload),
  });
}

async function body(res: Response) { return (await res.json()) as any; }

describe('content sign-in', () => {
  test('a page request without a cookie redirects to handoff with its path', async () => {
    const res = await app.request('/a/abc123abc123/docs/x.html?q=1');
    expect(res.status).toBe(302);
    expect(res.headers.get('location'))
      .toBe(`${BASE}/auth/handoff?return=${encodeURIComponent('/a/abc123abc123/docs/x.html?q=1')}`);
  });

  test('accept sets the content cookie and redirects to the page', async () => {
    const code = await handoffCode({ email: 'a@x.com', nonce: 'n1' });
    const res = await app.request(`/auth/accept?code=${code}&return=${encodeURIComponent('/a/abc/')}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/a/abc/');
    const line = res.headers.getSetCookie().find((l) => l.startsWith('artifactory_content='))!;
    expect(line).toContain(`Max-Age=${SEVEN_DAYS}`);
    expect(line).toContain('HttpOnly');
  });

  test('accept sends an unsafe return path to /', async () => {
    const code = await handoffCode({ email: 'a@x.com', nonce: 'n1' });
    const res = await app.request(`/auth/accept?code=${code}&return=${encodeURIComponent('//evil.test/')}`);
    expect(res.headers.get('location')).toBe('/');
  });

  test('a handoff code works once', async () => {
    const code = await handoffCode({ email: 'a@x.com', nonce: 'n1' });
    expect((await app.request(`/auth/accept?code=${code}`)).status).toBe(302);
    const again = await app.request(`/auth/accept?code=${code}`);
    expect(again.status).toBe(403);
    expect(again.headers.getSetCookie()).toEqual([]);
  });

  test('an expired or tampered code returns 403', async () => {
    const old = await handoffCode({ email: 'a@x.com', nonce: 'n1' }, 60, new Date(deps.now().getTime() - 61_000));
    const good = await handoffCode({ email: 'a@x.com', nonce: 'n2' });
    const tampered = `${good.slice(0, -2)}${good.endsWith('AA') ? 'BB' : 'AA'}`;
    const session = await sign(deps.config.sessionSecret, 'session', { email: 'a@x.com', nonce: 'n3' }, 60, deps.now());
    for (const code of [old, tampered, session, '']) {
      const res = await app.request(`/auth/accept?code=${code}`);
      expect(res.status).toBe(403);
      expect(res.headers.getSetCookie()).toEqual([]);
    }
  });

  test('a code for an email off the allowlist returns 403', async () => {
    const code = await handoffCode({ email: 'z@x.com', nonce: 'n1' });
    const res = await app.request(`/auth/accept?code=${code}`);
    expect(res.status).toBe(403);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  test('a session cookie presented as a content cookie is rejected', async () => {
    const res = await app.request('/a/abc123abc123/', { headers: { cookie: await contentCookie('a@x.com', 'session') } });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('/auth/handoff');
  });

  test('a content cookie for an email no longer allowed is logged out', async () => {
    const res = await app.request('/a/abc123abc123/', { headers: { cookie: await contentCookie('z@x.com') } });
    expect(res.status).toBe(302);
  });

  test('a return path over the length limit sends the handoff return=/', async () => {
    const res = await app.request(`/a/abc123abc123/${'x'.repeat(2100)}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${BASE}/auth/handoff?return=${encodeURIComponent('/')}`);
  });

  test('clear removes the cookie and sends the viewer to the signed-out page, not to login', async () => {
    const res = await app.request('/auth/clear');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${BASE}/auth/signed-out`);
    expect(res.headers.getSetCookie()[0]).toContain('Max-Age=0');
  });
});

describe('pages and files', () => {
  test('serves index.html with the script, the policy, nosniff, and Referrer-Policy: no-referrer', async () => {
    const a = await page();
    const res = await get(`/a/${a.id}/`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toMatch(/^<html><head><script>[\s\S]*window\.artifactory[\s\S]*<\/script><title>x<\/title>/);
    expect(res.headers.get('content-security-policy')).toBe(contentPolicy(deps.config.cdnAllowlist));
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  test('the policy lists each CDN host and limits connect-src to self', () => {
    expect(contentPolicy(['cdn.jsdelivr.net', 'unpkg.com'])).toBe(
      "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com; "
      + "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com; "
      + "font-src 'self' data: https://cdn.jsdelivr.net https://unpkg.com; "
      + "img-src 'self' data: blob: https://cdn.jsdelivr.net https://unpkg.com; connect-src 'self'; form-action 'self'; "
      + "base-uri 'self'; frame-ancestors 'none'; object-src 'none'; webrtc 'block'",
    );
  });

  test('the default policy names none of the npm-wide CDN hosts', async () => {
    const res = await get(`/a/${(await page()).id}/`);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain('https://cdnjs.cloudflare.com');
    for (const host of ['cdn.jsdelivr.net', 'unpkg.com', 'esm.sh']) expect(csp).not.toContain(host);
  });

  test('injects into a page with no head or html element', async () => {
    const a = await page('<h1>hi</h1>');
    const text = await (await get(`/a/${a.id}/`)).text();
    expect(text).toMatch(/^<script>[\s\S]*window\.artifactory[\s\S]*<\/script><h1>hi<\/h1>$/);
  });

  test('injects after a leading doctype when there is no head element', async () => {
    const a = await page('\uFEFF \n<!DOCTYPE html><h1>hi</h1>');
    const bytes = await (await get(`/a/${a.id}/`)).arrayBuffer();
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    expect(text).toMatch(/^\uFEFF \n<!DOCTYPE html><script>[\s\S]*window\.artifactory[\s\S]*<\/script><h1>hi<\/h1>$/);
  });

  test('skips a head tag inside a comment before the real head', async () => {
    const a = await page('<!-- <head> --><html><head><title>x</title></head></html>');
    const text = await (await get(`/a/${a.id}/`)).text();
    expect(text).toMatch(/^<!-- <head> --><html><head><script>[\s\S]*<\/script><title>x<\/title>/);
  });

  test('a missing trailing slash redirects to add it', async () => {
    const a = await page();
    const res = await get(`/a/${a.id}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`/a/${a.id}/`);
    const versioned = await get(`/a/${a.id}/v/1`);
    expect(versioned.headers.get('location')).toBe(`/a/${a.id}/v/1/`);
  });

  test('serves a non-HTML file byte for byte with its content type', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 255, 1]);
    const a = await publish([{ path: 'index.html', content: utf8('<p>x</p>') }, { path: 'img/a b.png', content: bytes }]);
    const res = await get(`/a/${a.id}/img/a%20b.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    expect(res.headers.get('content-security-policy')).toBe(contentPolicy(deps.config.cdnAllowlist));
  });

  test('does not inject into other HTML files', async () => {
    const a = await publish([{ path: 'index.html', content: utf8('<p>x</p>') }, { path: 'b.html', content: utf8('<p>b</p>') }]);
    expect(await (await get(`/a/${a.id}/b.html`)).text()).toBe('<p>b</p>');
  });

  test('serves a named file from an older version', async () => {
    const a = await publish([{ path: 'index.html', content: utf8('<p>one</p>') }, { path: 'data.txt', content: utf8('v1') }]);
    await deps.service.publish(ACTOR, {
      artifactId: a.id, project: 'demo', baseVersion: 1,
      files: [{ path: 'index.html', content: utf8('<p>two</p>') }, { path: 'data.txt', content: utf8('v2') }],
    });
    expect(await (await get(`/a/${a.id}/data.txt`)).text()).toBe('v2');
    expect(await (await get(`/a/${a.id}/v/1/data.txt`)).text()).toBe('v1');
    expect(await (await get(`/a/${a.id}/v/1/`)).text()).toContain('<p>one</p>');
  });

  test('an unknown artifact or path returns 404', async () => {
    const a = await page();
    for (const path of [
      '/a/zzzzzzzzzzzz/', `/a/${a.id}/nope.js`, `/a/${a.id}/v/9/`, `/a/${a.id}/v/0/`, `/a/${a.id}/v/x/`,
      `/a/${a.id}/v/99999999999999999999/`, `/a/${a.id}/%E0%A4%A`,
    ]) {
      const res = await get(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('content-type'), path).toContain('text/plain');
    }
  });

  test('refuses service worker registration', async () => {
    const a = await publish([{ path: 'index.html', content: utf8('<p>x</p>') }, { path: 'sw.js', content: utf8('') }]);
    expect((await get(`/a/${a.id}/sw.js`, { headers: { 'service-worker': 'script' } })).status).toBe(403);
  });
});

describe('page queries', () => {
  async function withDatabase() {
    const a = await page();
    await deps.service.dbCreate(ACTOR, 'demo', 'notes');
    return a;
  }

  test('a page query writes and reads, audited under the viewer email and artifact id', async () => {
    const a = await withDatabase();
    await query('demo', 'notes', { sql: 'CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT, raw BLOB)', artifact_id: a.id });
    const write = await query('demo', 'notes', {
      sql: "INSERT INTO t (body, raw) VALUES (?, X'00FF10')", params: ['hello'], artifact_id: a.id,
    });
    expect(write.status).toBe(200);
    expect((await body(write)).data.rowsWritten).toBe(1);
    const read = await body(await query('demo', 'notes', { sql: 'SELECT body, raw FROM t', artifact_id: a.id }));
    expect(read).toEqual({
      success: true, error: null,
      data: { columns: ['body', 'raw'], rows: [['hello', 'AP8Q']], rowsWritten: 0, truncated: false },
    });
    const entry = (await deps.meta.listAudit(10)).find((e) => e.detail?.startsWith('INSERT'));
    expect(entry).toMatchObject({ account: 'a@x.com', machine: 'page', target: `demo/notes via ${a.id}` });
  });

  test('returns the schema', async () => {
    const a = await withDatabase();
    await query('demo', 'notes', { sql: 'CREATE TABLE t (id INTEGER)', artifact_id: a.id });
    const res = await get('/p/demo/db/notes/schema');
    expect((await body(res)).data[0].name).toBe('t');
  });

  test('a query POST without a cookie returns 401', async () => {
    const res = await app.request('/p/demo/db/notes/query', {
      method: 'POST', headers: { origin: CONTENT, 'content-type': 'application/json' }, body: '{}',
    });
    expect(res.status).toBe(401);
    expect((await app.request('/p/demo/db/notes/schema')).status).toBe(401);
  });

  test('a query POST with a foreign Origin returns 403', async () => {
    const a = await withDatabase();
    const res = await query('demo', 'notes', { sql: 'SELECT 1', artifact_id: a.id }, { origin: BASE });
    expect(res.status).toBe(403);
    expect(await body(res)).toEqual({ success: false, data: null, error: expect.any(String) });
  });

  test('rejects a malformed, unknown, or foreign artifact id with 400', async () => {
    const a = await withDatabase();
    const other = await publish([{ path: 'index.html', content: utf8('<p>o</p>') }], 'other');
    for (const id of ['BAD', 'zzzzzzzzzzzz', other.id, undefined]) {
      const res = await query('demo', 'notes', { sql: 'SELECT 1', artifact_id: id });
      expect(res.status, String(id)).toBe(400);
      expect((await body(res)).success).toBe(false);
    }
    expect((await query('demo', 'notes', { sql: 'SELECT 1', artifact_id: a.id })).status).toBe(200);
  });

  test('rejects a body over 1 MB with 413', async () => {
    const a = await withDatabase();
    const res = await query('demo', 'notes', { sql: `SELECT '${'x'.repeat(1024 * 1024)}'`, artifact_id: a.id });
    expect(res.status).toBe(413);
  });

  test('an unknown database returns a 404 envelope', async () => {
    const a = await page();
    const res = await query('demo', 'missing', { sql: 'SELECT 1', artifact_id: a.id });
    expect(res.status).toBe(404);
    expect(await body(res)).toMatchObject({ success: false, data: null });
  });
});

describe('isolation', () => {
  test('management routes do not exist here', async () => {
    const cookie = await contentCookie();
    for (const [method, path] of [
      ['GET', '/api/projects'], ['POST', '/mcp'], ['GET', '/'], ['GET', '/auth/login'],
      ['GET', '/auth/handoff'], ['POST', '/auth/mock'], ['GET', '/auth/callback'],
    ] as const) {
      const res = await app.request(path, { method, headers: { cookie, origin: CONTENT } });
      expect(res.status, path).toBe(404);
    }
  });

  test('the script escapes its project and artifact id', () => {
    const script = pageScript('"</script><script>alert(1)</script>', 'a\u2028b\u2029&>');
    expect(script).not.toMatch(/<\/script|<script|[\u2028\u2029]/);
    expect(script).toContain('"\\"\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e"');
    expect(script).toContain('"a\\u2028b\\u2029\\u0026\\u003e"');
    expect(script).toContain("credentials: 'same-origin'");
    expect(script).toContain('encodeURIComponent');
  });
});

describe('response headers', () => {
  function expectHeaders(res: Response, label: string) {
    expect(res.headers.get('content-security-policy'), label).toBe(contentPolicy(deps.config.cdnAllowlist));
    expect(res.headers.get('x-content-type-options'), label).toBe('nosniff');
    expect(res.headers.get('referrer-policy'), label).toBe('no-referrer');
    expect(res.headers.get('cross-origin-resource-policy'), label).toBe('same-origin');
    expect(res.headers.get('x-dns-prefetch-control'), label).toBe('off');
    expect(res.headers.get('cache-control'), label).toBe('private, no-store');
    expect(res.headers.get('access-control-allow-origin'), label).toBeNull();
  }

  test('every response class carries the security and cache headers', async () => {
    const a = await page();
    await deps.service.dbCreate(ACTOR, 'demo', 'notes');
    const cases: [string, Response, number][] = [
      ['page', await get(`/a/${a.id}/`), 200],
      ['redirect', await get(`/a/${a.id}`), 302],
      ['not found', await get('/nothing'), 404],
      ['db 401', await app.request('/p/demo/db/notes/schema'), 401],
      ['origin 403', await query('demo', 'notes', { sql: 'SELECT 1', artifact_id: a.id }, { origin: BASE }), 403],
      ['service worker 403', await get(`/a/${a.id}/`, { headers: { 'service-worker': 'script' } }), 403],
      ['accept 302', await app.request(`/auth/accept?code=${await handoffCode({ email: 'a@x.com', nonce: 'h' })}`), 302],
    ];
    for (const [label, res, status] of cases) {
      expect(res.status, label).toBe(status);
      expectHeaders(res, label);
    }
  });

  test('a 500 carries the headers and logs the error without the cookie', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = createContentApp({ ...deps, service: { ...deps.service, file: async () => { throw new Error('boom'); } } });
    const cookie = await contentCookie();
    const res = await broken.request('/a/abc123abc123/', { headers: { cookie } });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('Internal error');
    expectHeaders(res, '500');
    expect(logged).toHaveBeenCalledOnce();
    expect(JSON.stringify(logged.mock.calls)).not.toContain(cookie.split('=')[1]);
    logged.mockRestore();
  });
});
