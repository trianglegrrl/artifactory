import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, test, vi } from 'vitest';
import { createFetchHandler } from '../../src/cloudflare/worker';

const SECRET = 'l'.repeat(32);
const machineHeaders = {
  authorization: `Bearer ${SECRET}`, 'x-artifactory-account': 'a@x.com', 'content-type': 'application/json',
};

async function post(path: string, payload: unknown): Promise<{ status: number; body: any }> {
  const res = await SELF.fetch(`http://localhost${path}`, {
    method: 'POST', headers: machineHeaders, body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json() };
}

describe('worker routing', () => {
  test('sends the management hostname to the management app and the content hostname to the content app', async () => {
    expect((await SELF.fetch('http://localhost/auth/login')).status).toBe(200);
    expect((await SELF.fetch('http://127.0.0.1/auth/login')).status).toBe(404);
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

describe('worker configuration errors', () => {
  test('a missing setting produces a 500 whose body names it', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handler = createFetchHandler();
    const broken = { ...env, SESSION_SECRET: undefined } as unknown as typeof env;
    const res = await handler(new Request('http://localhost/auth/login'), broken);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toContain('SESSION_SECRET');
    expect(text).not.toContain(SECRET);
    spy.mockRestore();
  });
});
