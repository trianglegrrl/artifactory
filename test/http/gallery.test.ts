import { describe, expect, test } from 'vitest';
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
    for (const path of ['/', '/projects/demo', `/artifacts/${art.id}`, '/projects/demo/databases/tasks']) {
      const res = await app.request(path);
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(`/auth/login?return=${encodeURIComponent(path)}`);
    }
    const del = await app.request(`/artifacts/${art.id}/delete`, { method: 'POST', headers: { origin: BASE } });
    expect(del.status).toBe(401);
    expect(await deps.service.list('demo')).toHaveLength(1);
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
    expect(page).toContain('confirm(');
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
    expect(await deps.service.list('demo')).toHaveLength(1);
    const res = await post(url);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/projects/demo');
    expect(await deps.service.list('demo')).toHaveLength(0);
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
      "; base-uri 'none'; frame-ancestors 'none'; script-src 'unsafe-inline'";
    for (const res of [await get('/'), await get('/projects/nope'), await app.request('/auth/login')]) {
      expect(res.headers.get('content-security-policy')).toBe(policy);
    }
    const api = await app.request('/api/projects');
    expect(api.headers.get('content-security-policy')).toBeNull();
  });
});
