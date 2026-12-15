import { describe, expect, test, vi } from 'vitest';
import { createManagementApp, type AppDeps } from '../../src/http/management';
import { sign } from '../../src/http/tokens';
import { testDeps } from './helpers';

const BASE = 'http://localhost:8787';
const CONTENT = 'http://127.0.0.1:8788';
const actor = { account: 'a@x.com', machine: 'laptop' };
const bytes = (s: string) => new TextEncoder().encode(s);

async function setup() {
  const deps: AppDeps = await testDeps();
  const cookie = `artifactory_session=${await sign(deps.config.sessionSecret, 'session', { email: 'a@x.com' }, 600, deps.now())}`;
  const app = createManagementApp(deps);
  const get = (path: string) => app.request(path, { headers: { cookie } });
  const post = (path: string, origin: string | null = BASE) =>
    app.request(path, { method: 'POST', headers: { cookie, ...(origin ? { origin } : {}) } });
  return { deps, app, get, post };
}

const publish = (deps: AppDeps, extra: object = {}) =>
  deps.service.publish(actor, {
    project: 'demo', createProject: true, title: 'Pipeline', files: [{ path: 'index.html', content: bytes('<p>hi</p>') }], ...extra,
  });

describe('gallery', () => {
  test('every gallery route redirects to login without a session', async () => {
    const { deps, app } = await setup();
    const art = await publish(deps);
    for (const path of ['/', '/artifacts', '/artifacts?q=a&author=b', '/projects/demo', `/artifacts/${art.id}`, '/projects/demo/databases/tasks']) {
      const res = await app.request(path);
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(`/auth/login?return=${encodeURIComponent(path)}`);
    }
    const del = await app.request(`/artifacts/${art.id}/delete`, { method: 'POST', headers: { origin: BASE } });
    expect(del.status).toBe(401);
    expect((await deps.service.list({ project: 'demo' })).artifacts).toHaveLength(1);
  });

  test('the project list shows counts, the viewer, and a logout form', async () => {
    const { deps, get } = await setup();
    await publish(deps);
    await publish(deps, { title: 'Second' });
    await deps.service.dbCreate(actor, 'demo', 'tasks');
    const page = await (await get('/')).text();
    expect(page).toContain('a@x.com');
    expect(page).toContain('2 artifacts');
    expect(page).toContain('1 database');
    expect(page).toContain('href="/projects/demo"');
    expect(page).toContain('action="/auth/logout"');
    expect(page).toContain('title="2026-01-02T03:04:05.000Z"');
    expect(page).toContain('just now');
  });

  test('titles, labels, and names are escaped', async () => {
    const { deps, get } = await setup();
    const art = await publish(deps, { title: '<script>x</script>', label: '<b>"hi"</b>' });
    const pages = [await get('/projects/demo'), await get(`/artifacts/${art.id}`)];
    for (const res of pages) {
      const text = await res.text();
      expect(text).toContain('&lt;script&gt;x&lt;/script&gt;');
      expect(text).not.toContain('<script>x</script>');
    }
    expect(await (await get(`/artifacts/${art.id}`)).text()).toContain('&lt;b&gt;');
    const missing = await (await get('/projects/%3Cimg%3E')).text();
    expect(missing).toContain('&lt;img&gt;');
    expect(missing).not.toContain('<img>');
  });

  test('the project page lists artifacts and databases', async () => {
    const { deps, get } = await setup();
    await publish(deps);
    await deps.service.dbCreate(actor, 'demo', 'tasks');
    await deps.service.dbQuery(actor, 'demo', 'tasks', [{ sql: 'CREATE TABLE t (a INTEGER)' }]);
    const page = await (await get('/projects/demo')).text();
    expect(page).toContain('Pipeline');
    expect(page).toContain('v1');
    expect(page).toContain('laptop / a@x.com');
    expect(page).toContain('href="/projects/demo/databases/tasks"');
    expect(page).toContain('1 table');
  });

  test('the artifact page links each version to the content origin', async () => {
    const { deps, get } = await setup();
    const art = await publish(deps, { label: 'first' });
    await publish(deps, { artifactId: art.id, label: 'second', baseVersion: 1 });
    const page = await (await get(`/artifacts/${art.id}`)).text();
    expect(page).toContain(`href="${CONTENT}/a/${art.id}/"`);
    expect(page).toContain(`href="${CONTENT}/a/${art.id}/v/1/"`);
    expect(page).not.toContain(`/v/2/`);
    expect(page).toContain('first');
    expect(page).toContain('second');
    expect(page).toContain('rel="noopener noreferrer"');
    expect(page).toContain('target="_blank"');
    expect(page).toContain(`action="/artifacts/${art.id}/delete"`);
  });

  test('the database page shows columns and row counts', async () => {
    const { deps, get } = await setup();
    await publish(deps);
    await deps.service.dbCreate(actor, 'demo', 'tasks');
    await deps.service.dbQuery(actor, 'demo', 'tasks', [
      { sql: 'CREATE TABLE "we""ird" (id INTEGER PRIMARY KEY, name TEXT)' },
      { sql: 'INSERT INTO "we""ird" (name) VALUES (?), (?)', params: ['a', 'b'] },
    ]);
    const before = (await deps.meta.listAudit(100)).length;
    const res = await get('/projects/demo/databases/tasks');
    const page = await res.text();
    expect(res.status).toBe(200);
    expect(page).toContain('we&quot;ird');
    expect(page).toContain('name');
    expect(page).toContain('TEXT');
    expect(page).toContain('2 rows');
    expect((await deps.meta.listAudit(100)).length).toBe(before);
  });

  test('a database with no tables says so', async () => {
    const { deps, get } = await setup();
    await publish(deps);
    await deps.service.dbCreate(actor, 'demo', 'tasks');
    expect(await (await get('/projects/demo/databases/tasks')).text()).toContain('No tables yet.');
  });

  test('delete requires POST with the management Origin, then removes the artifact', async () => {
    const { deps, get, post } = await setup();
    const art = await publish(deps);
    const url = `/artifacts/${art.id}/delete`;
    expect((await get(url)).status).toBe(404);
    expect((await post(url, 'http://evil.example')).status).toBe(403);
    expect((await post(url, null)).status).toBe(403);
    expect((await deps.service.list({ project: 'demo' })).artifacts).toHaveLength(1);
    const res = await post(url);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/projects/demo');
    expect((await deps.service.list({ project: 'demo' })).artifacts).toHaveLength(0);
    const audit = (await deps.meta.listAudit(10)).find((e) => e.action === 'artifact.delete');
    expect(audit).toMatchObject({ account: 'a@x.com', machine: 'browser', target: art.id });
  });

  test('an unknown project, artifact, database, or delete returns a 404 page', async () => {
    const { deps, get, post } = await setup();
    await publish(deps);
    for (const path of ['/projects/nope', '/artifacts/nope', '/projects/demo/databases/nope', '/projects/nope/databases/x']) {
      const res = await get(path);
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(await res.text()).toContain('Artifactory');
    }
    expect((await get('/projects/nope')).status).toBe(404);
    expect(await (await get('/projects/nope')).text()).toContain('No project named &quot;nope&quot;.');
    expect((await post('/artifacts/nope/delete')).status).toBe(404);
  });

  test('the empty states read as specified', async () => {
    const { deps, get } = await setup();
    expect(await (await get('/')).text()).toContain('No projects yet. Publish an artifact to create one.');
    await deps.service.publish(actor, { project: 'demo', createProject: true, title: 'T', files: [{ path: 'index.html', content: bytes('x') }] })
      .then((a) => deps.service.remove(actor, a.id));
    const page = await (await get('/projects/demo')).text();
    expect(page).toContain('No artifacts yet.');
    expect(page).toContain('No databases yet.');
  });

  test('gallery and login HTML carry the strict policy; the API does not', async () => {
    const { deps, app, get } = await setup();
    await publish(deps);
    const policy = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' " + CONTENT +
      "; base-uri 'none'; frame-ancestors 'none'";
    for (const res of [await get('/'), await get('/projects/nope'), await app.request('/auth/login')]) {
      expect(res.headers.get('content-security-policy')).toBe(policy);
    }
    expect(policy).not.toContain('script-src');
    expect(policy.replace("style-src 'unsafe-inline'", '')).not.toContain('unsafe-inline');
    const api = await app.request('/api/projects');
    expect(api.headers.get('content-security-policy')).toBeNull();
  });

  test('no gallery or login page carries script, handlers, or javascript: links', async () => {
    const { deps, app, get } = await setup();
    const art = await publish(deps);
    await deps.service.dbCreate(actor, 'demo', 'tasks');
    const paths = ['/', '/artifacts?q=x', '/projects/demo', `/artifacts/${art.id}`, '/projects/demo/databases/tasks', '/projects/nope'];
    const pages = [...(await Promise.all(paths.map((p) => get(p)))), await app.request('/auth/login')];
    for (const res of pages) {
      const text = (await res.text()).toLowerCase();
      for (const bad of ['<script', 'onsubmit', 'onclick', 'javascript:']) expect(text).not.toContain(bad);
    }
  });

  test('delete sits behind a details element with a plain-language confirmation', async () => {
    const { deps, get } = await setup();
    const art = await publish(deps);
    const page = await (await get(`/artifacts/${art.id}`)).text();
    expect(page).toContain('<details>');
    expect(page).toContain('<summary>Delete</summary>');
    expect(page).toContain('This permanently deletes the artifact and all its versions.');
    expect(page).toContain('Delete permanently');
  });

  test('a failed row count shows a dash and the log names the table but not the SQL', async () => {
    const { deps, get } = await setup();
    await publish(deps);
    await deps.service.dbCreate(actor, 'demo', 'tasks');
    await deps.service.dbQuery(actor, 'demo', 'tasks', [{ sql: 'CREATE TABLE orders_zz (a INTEGER)' }]);
    const real = deps.service.dbQuery;
    vi.spyOn(deps.service, 'dbQuery').mockImplementation((a, p, n, st) =>
      st[0]?.sql.startsWith('SELECT count') ? Promise.reject(new Error('boom')) : real(a, p, n, st));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await get('/projects/demo/databases/tasks');
    const page = await res.text();
    expect(res.status).toBe(200);
    expect(page).toContain('<span class="meta">-</span>');
    const line = log.mock.calls.flat().join(' ');
    expect(line).toContain('demo');
    expect(line).toContain('tasks');
    expect(line).toContain('orders_zz');
    expect(line).not.toContain('SELECT');
    log.mockRestore();
  });

  test('a table name with a line break stays on one log line, JSON-quoted', async () => {
    const { deps, get } = await setup();
    await publish(deps);
    await deps.service.dbCreate(actor, 'demo', 'tasks');
    const table = 'a\nFORGED line';
    await deps.service.dbQuery(actor, 'demo', 'tasks', [{ sql: `CREATE TABLE "${table}" (a INTEGER)` }]);
    const real = deps.service.dbQuery;
    vi.spyOn(deps.service, 'dbQuery').mockImplementation((a, p, n, st) =>
      st[0]?.sql.startsWith('SELECT count') ? Promise.reject(new Error('boom')) : real(a, p, n, st));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await get('/projects/demo/databases/tasks');
    const line = log.mock.calls.flat().join(' ');
    expect(line).not.toContain('\n');
    expect(line).toContain(JSON.stringify(table));
    log.mockRestore();
  });

  test('a database whose schema fails shows a dash instead of failing the project page', async () => {
    const { deps, get } = await setup();
    await publish(deps);
    await deps.service.dbCreate(actor, 'demo', 'tasks');
    vi.spyOn(deps.service, 'dbSchema').mockRejectedValue(new Error('boom'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await get('/projects/demo');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<span class="meta">-</span>');
    log.mockRestore();
  });

  test('machine, account, database, and table names are escaped', async () => {
    const { deps, get } = await setup();
    const evil = { account: '<i>a</i>@x.com', machine: '<b>m</b>' };
    const art = await deps.service.publish(evil, {
      project: 'demo', createProject: true, title: 'T', files: [{ path: 'index.html', content: bytes('x') }],
    });
    await deps.service.dbCreate(actor, 'demo', 'tasks');
    await deps.service.dbQuery(actor, 'demo', 'tasks', [{ sql: 'CREATE TABLE "<u>t</u>" ("<s>c</s>" TEXT)' }]);
    const pages = [await get('/projects/demo'), await get(`/artifacts/${art.id}`), await get('/projects/demo/databases/tasks')];
    const texts = await Promise.all(pages.map((r) => r.text()));
    for (const t of texts.slice(0, 2)) {
      expect(t).toContain('&lt;b&gt;m&lt;/b&gt;');
      expect(t).not.toContain('<b>m</b>');
    }
    expect(texts[2]).toContain('&lt;u&gt;t&lt;/u&gt;');
    expect(texts[2]).toContain('&lt;s&gt;c&lt;/s&gt;');
    expect(texts[2]).not.toContain('<u>');
    await deps.meta.createDatabase({
      id: 'hostile-db', project: 'demo', name: '<db>x</db>', account: 'a@x.com', machine: 'laptop', createdAt: deps.now().toISOString(),
    });
    for (const t of texts.slice(0, 2)) {
      expect(t).toContain('&lt;i&gt;a&lt;/i&gt;@x.com');
      expect(t).not.toContain('<i>a</i>');
    }
    const project = await (await get('/projects/demo')).text();
    expect(project).toContain('&lt;db&gt;x&lt;/db&gt;');
    expect(project).not.toContain('<db>');
  });

  test('the all-artifacts page lists every project and is linked from the header', async () => {
    const { deps, get } = await setup();
    await publish(deps);
    await publish(deps, { project: 'other', title: 'Roadmap' });
    const page = await (await get('/artifacts')).text();
    expect(page).toContain('Pipeline');
    expect(page).toContain('Roadmap');
    expect(page).toContain('href="/projects/demo"');
    expect(page).toContain('href="/projects/other"');
    expect(await (await get('/')).text()).toContain('href="/artifacts"');
  });

  test('both lists filter from the query string and keep the values in the form', async () => {
    const { deps, get } = await setup();
    await publish(deps);
    await publish(deps, { title: 'Roadmap' });
    for (const path of ['/artifacts', '/projects/demo']) {
      const page = await (await get(`${path}?q=road&author=&updated_since=2026-01-01&updated_before=`)).text();
      expect(page).toContain('Roadmap');
      expect(page).not.toContain('Pipeline');
      expect(page).toContain('value="road"');
      expect(page).toContain('value="2026-01-01"');
      expect(await (await get(`${path}?q=zzz`)).text()).toContain('No artifacts match these filters.');
    }
  });

  test('the form shows the active project and the date of an active time', async () => {
    const { deps, get } = await setup();
    await publish(deps);
    await publish(deps, { project: 'other', title: 'Roadmap' });
    const chosen = await (await get('/artifacts?project=other')).text();
    expect(chosen).toContain('Roadmap');
    expect(chosen).not.toContain('Pipeline');
    expect(chosen).toMatch(/<option value="other" selected/);
    const unknown = await (await get('/artifacts?project=nope')).text();
    expect(unknown).not.toContain('Roadmap');
    expect(unknown).toMatch(/<option value="nope" selected/);
    expect(await (await get('/artifacts?updated_since=2026-01-01T09:00:00Z')).text()).toContain('value="2026-01-01"');
  });

  test('a project page ignores a project filter in the query string', async () => {
    const { deps, get } = await setup();
    await publish(deps);
    await publish(deps, { project: 'other', title: 'Roadmap' });
    const page = await (await get('/projects/demo?project=other')).text();
    expect(page).toContain('Pipeline');
    expect(page).not.toContain('Roadmap');
  });

  test('a long list links to the next page and keeps its filters', async () => {
    const { deps, get } = await setup();
    for (let i = 0; i < 51; i++) await publish(deps, { title: `Item & ${i}.` });
    for (const path of ['/artifacts', '/projects/demo']) {
      const page = await (await get(`${path}?q=item+%26`)).text();
      expect(page.match(/Item &amp; \d+\./g)).toHaveLength(50);
      const next = /href="([^"]+)"[^>]*>Next page</.exec(page)?.[1]?.replaceAll('&amp;', '&');
      expect(next).toContain(`${path}?q=item+%26&cursor=`);
      const last = await (await get(next!)).text();
      expect(last.match(/Item &amp; \d+\./g)).toHaveLength(1);
      expect(last).not.toContain('Next page');
      expect(last).toContain('First page');
    }
  });

  test('an invalid filter gets a 400 page that says what is wrong', async () => {
    const { deps, get } = await setup();
    await publish(deps);
    for (const path of ['/artifacts', '/projects/demo']) {
      for (const query of ['cursor=nope', 'updated_since=yesterday', `q=${'x'.repeat(201)}`]) {
        const res = await get(`${path}?${query}`);
        expect(res.status).toBe(400);
        expect(res.headers.get('content-type')).toContain('text/html');
        expect(await res.text()).toContain('role="alert"');
      }
    }
  });

  test('filter values are escaped', async () => {
    const { get } = await setup();
    const page = await (await get(`/artifacts?q=${encodeURIComponent('"><script>x</script>')}`)).text();
    expect(page).not.toContain('<script>');
  });

  test('an unknown path returns 404 without a redirect', async () => {
    const { app } = await setup();
    const res = await app.request('/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('location')).toBeNull();
  });
});
