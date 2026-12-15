import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createFetchHandler } from '../../src/cloudflare/worker';

const SECRET = 'l'.repeat(32);
const NOT_CONFIGURED = 'Artifactory is not configured. See the server log.';
const machineHeaders = {
  authorization: `Bearer ${SECRET}`, 'x-artifactory-account': 'a@x.com', 'content-type': 'application/json',
};

async function post(path: string, payload: unknown): Promise<{ status: number; body: any }> {
  const res = await SELF.fetch(`http://localhost${path}`, {
    method: 'POST', headers: machineHeaders, body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json() };
}

const statusOf = async (url: string) => (await SELF.fetch(url, { redirect: 'manual' })).status;

describe('worker routing', () => {
  test('sends the management hostname to the management app and the content hostname to the content app', async () => {
    expect(await statusOf('http://localhost/auth/login')).toBe(200);
    expect(await statusOf('http://127.0.0.1/auth/login')).toBe(404);
    expect(await statusOf('http://127.0.0.1/a/abc123abc123/')).toBe(302);
  });

  test('matches hostnames regardless of case, port, or one trailing dot', async () => {
    expect(await statusOf('http://LOCALHOST/auth/login')).toBe(200);
    expect(await statusOf('http://localhost:9999/auth/login')).toBe(200);
    expect(await statusOf('http://localhost./auth/login')).toBe(200);
    expect(await statusOf('http://127.0.0.1./a/abc123abc123/')).toBe(302);
  });

  test('answers 404 with a short plain-text body for any other host', async () => {
    for (const url of ['http://artifactory.example.workers.dev/auth/login', 'http://localhost../auth/login',
      'http://other.localhost/api/projects']) {
      const res = await SELF.fetch(url, { headers: machineHeaders });
      expect(res.status, url).toBe(404);
      expect(res.headers.get('content-type')).toContain('text/plain');
      expect(await res.text()).toBe('Not found.');
    }
  });

  test('publishes and queries a database through D1, R2, and the Durable Object', async () => {
    const published = await post('/api/artifacts', {
      project: 'worker', create_project: true, title: 'T', files: [{ path: 'index.html', content: '<p>hi</p>' }],
    });
    expect(published.status).toBe(200);
    expect(published.body.success).toBe(true);
    const id = published.body.data.id;
    const page = await SELF.fetch(`http://localhost/api/artifacts/${id}?paths=index.html`, { headers: machineHeaders });
    expect(((await page.json()) as any).data.contents['index.html']).toBe('<p>hi</p>');

    expect((await post('/api/projects/worker/databases', { name: 'notes' })).status).toBe(200);
    const query = await post('/api/projects/worker/databases/notes/query', { statements: [
      { sql: 'CREATE TABLE t (v TEXT)' },
      { sql: 'INSERT INTO t (v) VALUES (?)', params: ['a'] },
      { sql: 'SELECT v FROM t' },
    ] });
    expect(query.status).toBe(200);
    expect(query.body.data[2].rows).toEqual([['a']]);
  });
});

describe('worker startup errors', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function startupFailure(overrides: Record<string, string | undefined>) {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = { ...env, ...overrides } as unknown as typeof env;
    const res = await createFetchHandler()(new Request('http://localhost/auth/login'), broken);
    return { res, logged: log.mock.calls.flat().map(String).join('\n') };
  }

  test('a missing setting answers a fixed 500 body and names the setting only in the log', async () => {
    const { res, logged } = await startupFailure({ SESSION_SECRET: undefined });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(NOT_CONFIGURED);
    expect(logged).toContain('SESSION_SECRET');
  });

  test('a bad machine entry keeps its text out of both the response and the log', async () => {
    const entry = 'justasecretwithnocolonxxxxxxxxxxxxxxxxxxxx';
    const { res, logged } = await startupFailure({ MACHINE_SECRETS: entry });
    expect(await res.text()).toBe(NOT_CONFIGURED);
    expect(logged).toContain('MACHINE_SECRETS entry 1');
    expect(logged).not.toContain(entry);
  });

  test('refuses BASE_URL and CONTENT_URL on the same hostname', async () => {
    const { res, logged } = await startupFailure({ BASE_URL: 'http://localhost:1', CONTENT_URL: 'http://localhost:2' });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(NOT_CONFIGURED);
    expect(logged).toMatch(/hostname/);
  });
});
