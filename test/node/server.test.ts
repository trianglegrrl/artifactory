import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { startNode } from '../../src/node/server';
import { LAPTOP_SECRET, baseEnv } from '../http/helpers';

type Running = Awaited<ReturnType<typeof startNode>>;

let dataDir: string;
let running: Running | undefined;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'artifactory-server-'));
});

afterEach(async () => {
  await running?.close();
  running = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

const start = async () => {
  running = await startNode({ ...baseEnv, DATA_DIR: dataDir, PORT: '0', CONTENT_PORT: '0' });
  return running;
};

const management = (path: string) => `http://127.0.0.1:${running!.ports.management}${path}`;
const content = (path: string) => `http://127.0.0.1:${running!.ports.content}${path}`;

/** Returns the `name=value` part of the cookie the response sets under `name`. */
function cookieFrom(res: Response, name: string): string {
  const line = res.headers.getSetCookie().find((l) => l.startsWith(`${name}=`));
  if (!line) throw new Error(`The response set no ${name} cookie.`);
  return line.split(';')[0]!;
}

/** Keeps the path and query of an absolute redirect, so it can be replayed against the real port. */
function pathOf(location: string | null): string {
  const url = new URL(location ?? '', 'http://unused');
  return url.pathname + url.search;
}

async function publish(): Promise<string> {
  const res = await fetch(management('/api/artifacts'), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${LAPTOP_SECRET}`, 'x-artifactory-account': 'a@x.com', 'content-type': 'application/json',
    },
    body: JSON.stringify({
      project: 'demo', create_project: true, title: 'T',
      files: [{ path: 'index.html', content: '<html><head></head><body>hello page</body></html>' }],
    }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

async function signInToContent(): Promise<string> {
  const login = await fetch(management('/auth/mock'), {
    method: 'POST', redirect: 'manual',
    headers: { origin: baseEnv.BASE_URL, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'a@x.com', return: '/' }),
  });
  expect(login.status).toBe(303);
  const handoff = await fetch(management('/auth/handoff?return=/'), {
    redirect: 'manual', headers: { cookie: cookieFrom(login, 'artifactory_session') },
  });
  expect(handoff.status).toBe(302);
  const accept = await fetch(content(pathOf(handoff.headers.get('location'))), { redirect: 'manual' });
  expect(accept.status).toBe(302);
  return cookieFrom(accept, 'artifactory_content');
}

describe('startNode', () => {
  test('serves login on the management port only', async () => {
    await start();
    expect((await fetch(management('/auth/login'))).status).toBe(200);
    expect((await fetch(content('/auth/login'))).status).toBe(404);
  });

  test('serves a published page on the content port after the handoff', async () => {
    await start();
    const id = await publish();
    const cookie = await signInToContent();
    const page = await fetch(content(`/a/${id}/`), { headers: { cookie } });
    expect(page.status).toBe(200);
    const text = await page.text();
    expect(text).toContain('hello page');
    expect(page.headers.get('content-security-policy')).toBeTruthy();
  });

  test('binds to 127.0.0.1 by default and reports the bound host', async () => {
    const { host } = await start();
    expect(host).toBe('127.0.0.1');
  });

  test('refuses mock login on a host that is not loopback', async () => {
    await expect(startNode({ ...baseEnv, DATA_DIR: dataDir, HOST: '0.0.0.0', PORT: '0', CONTENT_PORT: '0' }))
      .rejects.toThrow('AUTH_MODE mock requires HOST to be a loopback address.');
  });

  test('refuses to start without DATA_DIR and names it', async () => {
    await expect(startNode({ ...baseEnv, PORT: '0', CONTENT_PORT: '0' })).rejects.toThrow(/DATA_DIR/);
  });

  test('keeps data across close and restart', async () => {
    await start();
    const id = await publish();
    await running!.close();
    running = undefined;
    await start();
    const res = await fetch(management(`/api/artifacts/${id}?paths=index.html`), {
      headers: { authorization: `Bearer ${LAPTOP_SECRET}`, 'x-artifactory-account': 'a@x.com' },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { contents: Record<string, string> } }).data.contents['index.html'])
      .toContain('hello page');
  });
});
