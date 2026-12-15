import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Config } from '../../src/http/config';
import type { GoogleClient } from '../../src/http/google';
import { createManagementApp, type AppDeps } from '../../src/http/management';
import { cookieName } from '../../src/http/session';
import { sign, verify } from '../../src/http/tokens';
import { LAPTOP_SECRET, testDeps } from './helpers';

const BASE = 'http://localhost:8787';
const CONTENT = 'http://127.0.0.1:8788';
const SEVEN_DAYS = 7 * 24 * 60 * 60;

type FakeGoogle = GoogleClient & { result: { email: string; emailVerified: boolean }; exchanged: string[][] };

function fakeGoogle(): FakeGoogle {
  const fake: FakeGoogle = {
    result: { email: 'A@x.com', emailVerified: true },
    exchanged: [],
    authUrl: (state, verifier) => new URL(`https://google.test/auth?state=${state}&v=${verifier}`),
    exchange: async (code, verifier) => {
      fake.exchanged.push([code, verifier]);
      return fake.result;
    },
  };
  return fake;
}

async function setup(overrides: Partial<Config> = {}, google?: GoogleClient) {
  const deps: AppDeps = { ...(await testDeps(overrides)), google };
  return { deps, app: createManagementApp(deps) };
}

function cookies(res: Response): Record<string, string> {
  return Object.fromEntries(res.headers.getSetCookie().map((line) => {
    const [pair] = line.split(';');
    const eq = pair!.indexOf('=');
    return [pair!.slice(0, eq), line];
  }));
}

function cookieValue(line: string | undefined): string {
  return line!.split(';')[0]!.split('=').slice(1).join('=');
}

async function sessionCookie(deps: AppDeps, email = 'a@x.com', purpose: 'session' | 'content' = 'session', now = deps.now()) {
  return `artifactory_session=${await sign(deps.config.sessionSecret, purpose, { email }, SEVEN_DAYS, now)}`;
}

const mockPost = (form: Record<string, string>, origin: string | null = BASE) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', ...(origin ? { origin } : {}) },
  body: new URLSearchParams(form).toString(),
});

/** Runs GET /auth/login in google mode and returns the state and oauth cookie it set. */
async function startGoogleLogin(app: ReturnType<typeof createManagementApp>, ret: string) {
  const res = await app.request(`/auth/login?return=${encodeURIComponent(ret)}`);
  expect(res.status).toBe(302);
  const state = new URL(res.headers.get('location')!).searchParams.get('state')!;
  const oauth = cookies(res).artifactory_oauth;
  return { state, oauthCookie: `artifactory_oauth=${cookieValue(oauth)}`, oauthLine: oauth! };
}

describe('sessions', () => {
  test('an unauthenticated gallery request redirects to login with a return path', async () => {
    const { app } = await setup();
    const res = await app.request('/?view=grid');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`/auth/login?return=${encodeURIComponent('/?view=grid')}`);
  });

  test('a signed-in gallery request shows the viewer email', async () => {
    const { deps, app } = await setup();
    const res = await app.request('/', { headers: { cookie: await sessionCookie(deps) } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('a@x.com');
  });

  test('a non-GET request without a session gets 401', async () => {
    const { app } = await setup();
    const res = await app.request('/', { method: 'POST', headers: { origin: BASE } });
    expect(res.status).toBe(401);
  });

  test('a tampered or expired session cookie is treated as logged out', async () => {
    const { deps, app } = await setup();
    const good = await sessionCookie(deps);
    const tampered = good.slice(0, -2) + (good.endsWith('AA') ? 'BB' : 'AA');
    const expired = await sessionCookie(deps, 'a@x.com', 'session', new Date(deps.now().getTime() - (SEVEN_DAYS + 1) * 1000));
    for (const cookie of [tampered, expired, 'artifactory_session=garbage']) {
      const res = await app.request('/', { headers: { cookie } });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/auth/login?return=%2F');
    }
  });

  test('a content cookie presented as a session cookie is rejected', async () => {
    const { deps, app } = await setup();
    const res = await app.request('/', { headers: { cookie: await sessionCookie(deps, 'a@x.com', 'content') } });
    expect(res.status).toBe(302);
  });

  test('a session for an email no longer on the allowlist is treated as logged out', async () => {
    const { deps, app } = await setup();
    const res = await app.request('/', { headers: { cookie: await sessionCookie(deps, 'gone@x.com') } });
    expect(res.status).toBe(302);
  });

  test('a session cookie does not grant access to /api', async () => {
    const { deps, app } = await setup();
    const res = await app.request('/api/projects', { headers: { cookie: await sessionCookie(deps) } });
    expect(res.status).toBe(401);
    const machine = await app.request('/api/projects', {
      headers: { authorization: `Bearer ${LAPTOP_SECRET}`, 'x-artifactory-account': 'a@x.com' },
    });
    expect(machine.status).toBe(200);
  });
});

describe('mock login', () => {
  test('the login form lists the allowlisted emails and escapes the return path', async () => {
    const { app } = await setup({ allowedEmails: ['a@x.com', '<b>@x.com'] });
    const res = await app.request(`/auth/login?return=${encodeURIComponent('/p?a="><script>')}`);
    const page = await res.text();
    expect(res.status).toBe(200);
    expect(page).toContain('a@x.com');
    expect(page).toContain('&lt;b&gt;@x.com');
    expect(page).not.toContain('<script>');
    expect(page).toContain('name="return" value="/p?a=&quot;&gt;&lt;script&gt;"');
  });

  test('mock login sets a session cookie for an allowlisted email', async () => {
    const { deps, app } = await setup();
    const res = await app.request('/auth/mock', mockPost({ email: 'A@x.com', return: '/p/demo' }));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/p/demo');
    const line = cookies(res).artifactory_session!;
    expect(line).toContain('HttpOnly');
    expect(line).toContain('SameSite=Lax');
    expect(line).toContain('Path=/');
    expect(line).toContain(`Max-Age=${SEVEN_DAYS}`);
    expect(line.toLowerCase()).not.toContain('domain');
    const payload = await verify<{ email: string }>(deps.config.sessionSecret, 'session', cookieValue(line), deps.now());
    expect(payload).toEqual({ email: 'a@x.com' });
    const expiry = Number(cookieValue(line).split('.')[0]);
    expect(expiry).toBe(deps.now().getTime() / 1000 + SEVEN_DAYS);
  });

  test('mock login refuses an email off the allowlist', async () => {
    const { app } = await setup();
    const res = await app.request('/auth/mock', mockPost({ email: 'evil@x.com' }));
    expect(res.status).toBe(403);
    expect(cookies(res).artifactory_session).toBeUndefined();
  });

  test('mock routes return 404 in google mode', async () => {
    const google = fakeGoogle();
    const { app } = await setup({ authMode: 'google' }, google);
    const post = await app.request('/auth/mock', mockPost({ email: 'a@x.com' }));
    expect(post.status).toBe(404);
    const login = await app.request('/auth/login');
    expect(login.status).toBe(302);
    expect(login.headers.get('location')).toMatch(/^https:\/\/google\.test\//);
  });
});

describe('google login', () => {
  test('login sets a ten-minute oauth cookie and redirects to Google', async () => {
    const google = fakeGoogle();
    const { app } = await setup({ authMode: 'google' }, google);
    const { state, oauthLine } = await startGoogleLogin(app, '/p/demo');
    expect(state).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(oauthLine).toContain('Max-Age=600');
    expect(oauthLine).toContain('HttpOnly');
  });

  test('callback rejects a state that differs from the cookie', async () => {
    const google = fakeGoogle();
    const { app } = await setup({ authMode: 'google' }, google);
    const { oauthCookie } = await startGoogleLogin(app, '/');
    const res = await app.request('/auth/callback?code=c&state=wrong', { headers: { cookie: oauthCookie } });
    expect(res.status).toBe(400);
    expect(google.exchanged).toEqual([]);
    expect(cookies(res).artifactory_oauth).toContain('Max-Age=0');
    expect(cookies(res).artifactory_session).toBeUndefined();
  });

  test('callback without an oauth cookie returns 400', async () => {
    const google = fakeGoogle();
    const { app } = await setup({ authMode: 'google' }, google);
    const res = await app.request('/auth/callback?code=c&state=s');
    expect(res.status).toBe(400);
  });

  test.each([
    { email: 'a@x.com', emailVerified: false },
    { email: 'evil@x.com', emailVerified: true },
  ])('callback refuses %o', async (result) => {
    const google = fakeGoogle();
    google.result = result;
    const { app } = await setup({ authMode: 'google' }, google);
    const { state, oauthCookie } = await startGoogleLogin(app, '/');
    const res = await app.request(`/auth/callback?code=c&state=${state}`, { headers: { cookie: oauthCookie } });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('This Google account is not allowed.');
    expect(cookies(res).artifactory_session).toBeUndefined();
    expect(cookies(res).artifactory_oauth).toContain('Max-Age=0');
  });

  test('callback sets the session and redirects to the return path', async () => {
    const google = fakeGoogle();
    const { deps, app } = await setup({ authMode: 'google' }, google);
    const { state, oauthCookie } = await startGoogleLogin(app, '/p/demo?v=2');
    const res = await app.request(`/auth/callback?code=the-code&state=${state}`, { headers: { cookie: oauthCookie } });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/p/demo?v=2');
    expect(google.exchanged).toHaveLength(1);
    expect(google.exchanged[0]![0]).toBe('the-code');
    const session = cookieValue(cookies(res).artifactory_session);
    expect(await verify(deps.config.sessionSecret, 'session', session, deps.now())).toEqual({ email: 'a@x.com' });
    expect(cookies(res).artifactory_oauth).toContain('Max-Age=0');
  });
});

describe('return paths', () => {
  test.each(['//evil.example', 'https://evil.example', '/\\evil', 'evil', '/\tevil'])('return %s redirects to /', async (ret) => {
    const mock = await setup();
    const form = await (await mock.app.request(`/auth/login?return=${encodeURIComponent(ret)}`)).text();
    expect(form).toContain('name="return" value="/"');
    const posted = await mock.app.request('/auth/mock', mockPost({ email: 'a@x.com', return: ret }));
    expect(posted.headers.get('location')).toBe('/');

    const google = fakeGoogle();
    const g = await setup({ authMode: 'google' }, google);
    const { state, oauthCookie } = await startGoogleLogin(g.app, ret);
    const callback = await g.app.request(`/auth/callback?code=c&state=${state}`, { headers: { cookie: oauthCookie } });
    expect(callback.headers.get('location')).toBe('/');

    const handoff = await mock.app.request(`/auth/handoff?return=${encodeURIComponent(ret)}`, {
      headers: { cookie: await sessionCookie(mock.deps) },
    });
    expect(new URL(handoff.headers.get('location')!).searchParams.get('return')).toBe('/');
  });
});

describe('handoff', () => {
  test('handoff without a session redirects to login', async () => {
    const { app } = await setup();
    const res = await app.request('/auth/handoff?return=/p/demo');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`/auth/login?return=${encodeURIComponent('/auth/handoff?return=/p/demo')}`);
  });

  test('handoff redirects to the content origin with a code', async () => {
    const { deps, app } = await setup();
    const res = await app.request('/auth/handoff?return=/p/demo', { headers: { cookie: await sessionCookie(deps) } });
    expect(res.status).toBe(302);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const location = new URL(res.headers.get('location')!);
    expect(location.origin + location.pathname).toBe(`${CONTENT}/auth/accept`);
    expect(location.searchParams.get('return')).toBe('/p/demo');
    const code = location.searchParams.get('code')!;
    const payload = await verify<{ email: string; nonce: string }>(deps.config.sessionSecret, 'handoff', code, deps.now());
    expect(payload?.email).toBe('a@x.com');
    expect(payload?.nonce).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(Number(code.split('.')[0])).toBe(deps.now().getTime() / 1000 + 60);
    const again = await app.request('/auth/handoff?return=/p/demo', { headers: { cookie: await sessionCookie(deps) } });
    const second = new URL(again.headers.get('location')!).searchParams.get('code')!;
    const secondPayload = await verify<{ nonce: string }>(deps.config.sessionSecret, 'handoff', second, deps.now());
    expect(secondPayload?.nonce).not.toBe(payload?.nonce);
  });
});

describe('logout and origin checks', () => {
  test('logout clears the session and redirects to the content origin', async () => {
    const { deps, app } = await setup();
    const res = await app.request('/auth/logout', { method: 'POST', headers: { origin: BASE, cookie: await sessionCookie(deps) } });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`${CONTENT}/auth/clear`);
    expect(cookies(res).artifactory_session).toContain('Max-Age=0');
  });

  test.each([['mock'], ['google']] as const)('in %s mode the signed-out page needs no session and does not start a login', async (mode) => {
    const google = fakeGoogle();
    const authUrl = vi.spyOn(google, 'authUrl');
    const { app } = mode === 'google'
      ? await setup({ authMode: 'google', googleClientId: 'id', googleClientSecret: 'secret' }, google)
      : await setup();
    const res = await app.request('/auth/signed-out');
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('Signed out.');
    expect(text).toMatch(/<a href="\/auth\/login">Sign in<\/a>/);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(authUrl).not.toHaveBeenCalled();
  });

  test.each([['foreign', 'http://evil.example'], ['missing', null]])('POST with a %s Origin returns 403', async (_, origin) => {
    const { deps, app } = await setup();
    const login = await app.request('/auth/mock', mockPost({ email: 'a@x.com' }, origin));
    expect(login.status).toBe(403);
    expect(cookies(login).artifactory_session).toBeUndefined();
    const logout = await app.request('/auth/logout', {
      method: 'POST', headers: { cookie: await sessionCookie(deps), ...(origin ? { origin } : {}) },
    });
    expect(logout.status).toBe(403);
    expect(cookies(logout).artifactory_session).toBeUndefined();
  });

  test('cookies are Secure on an https origin and not on localhost', async () => {
    const local = await setup();
    const localRes = await local.app.request('/auth/mock', mockPost({ email: 'a@x.com' }));
    expect(cookies(localRes).artifactory_session).not.toContain('Secure');

    const google = fakeGoogle();
    const https = await setup({ authMode: 'google', baseUrl: 'https://art.example', contentUrl: 'https://content.example' }, google);
    const res = await https.app.request('http://localhost/auth/login?return=/');
    expect(cookies(res)['__Host-artifactory_oauth']).toContain('Secure');
    const state = new URL(res.headers.get('location')!).searchParams.get('state')!;
    const oauthCookie = `__Host-artifactory_oauth=${cookieValue(cookies(res)['__Host-artifactory_oauth'])}`;
    const callback = await https.app.request(`/auth/callback?code=c&state=${state}`, { headers: { cookie: oauthCookie } });
    expect(cookies(callback)['__Host-artifactory_session']).toContain('Secure');
  });
});

describe('referrer policy', () => {
  // Chrome sends `Origin: null` on a form POST from a no-referrer page, which the same-origin check refuses.
  test('every management response carries Referrer-Policy: same-origin', async () => {
    const { deps, app } = await setup();
    const responses = [
      await app.request('/', { headers: { cookie: await sessionCookie(deps) } }),
      await app.request('/'),
      await app.request('/auth/mock', mockPost({ email: 'evil@x.com' })),
      await app.request('/nowhere'),
    ];
    expect(responses.map((r) => r.status)).toEqual([200, 302, 403, 404]);
    for (const res of responses) expect(res.headers.get('referrer-policy')).toBe('same-origin');
  });
});

describe('cookie names', () => {
  const HTTPS = { baseUrl: 'https://art.example', contentUrl: 'https://content.example' };

  test('cookieName adds the __Host- prefix on https origins only', () => {
    expect(cookieName('session', 'https://art.example')).toBe('__Host-artifactory_session');
    expect(cookieName('content', 'https://content.example')).toBe('__Host-artifactory_content');
    expect(cookieName('oauth', 'https://art.example')).toBe('__Host-artifactory_oauth');
    expect(cookieName('session', 'http://localhost:8787')).toBe('artifactory_session');
    expect(cookieName('content', 'http://127.0.0.1:8788')).toBe('artifactory_content');
    expect(cookieName('oauth', 'http://localhost:8787')).toBe('artifactory_oauth');
  });

  test('an https origin sets, reads, and clears __Host- cookies', async () => {
    const google = fakeGoogle();
    const { app } = await setup({ authMode: 'google', ...HTTPS }, google);
    const login = await app.request('/auth/login?return=/');
    const oauth = cookies(login)['__Host-artifactory_oauth'];
    expect(oauth).toContain('Secure');
    const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
    const callback = await app.request(`/auth/callback?code=c&state=${state}`, {
      headers: { cookie: `__Host-artifactory_oauth=${cookieValue(oauth)}` },
    });
    expect(callback.status).toBe(302);
    expect(cookies(callback)['__Host-artifactory_oauth']).toContain('Max-Age=0');
    const session = cookies(callback)['__Host-artifactory_session'];
    expect(session).toContain('Secure');
    expect(cookies(callback).artifactory_session).toBeUndefined();

    const token = cookieValue(session);
    const home = await app.request('/', { headers: { cookie: `__Host-artifactory_session=${token}` } });
    expect(home.status).toBe(200);
    const logout = await app.request('/auth/logout', {
      method: 'POST', headers: { origin: HTTPS.baseUrl, cookie: `__Host-artifactory_session=${token}` },
    });
    expect(cookies(logout)['__Host-artifactory_session']).toContain('Max-Age=0');
  });

  test('a plain-named cookie is ignored on an https origin', async () => {
    const google = fakeGoogle();
    const { deps, app } = await setup({ authMode: 'google', ...HTTPS }, google);
    const res = await app.request('/', { headers: { cookie: await sessionCookie(deps) } });
    expect(res.status).toBe(302);
    const login = await app.request('/auth/login?return=/');
    const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
    const plainOauth = `artifactory_oauth=${cookieValue(cookies(login)['__Host-artifactory_oauth'])}`;
    const callback = await app.request(`/auth/callback?code=c&state=${state}`, { headers: { cookie: plainOauth } });
    expect(callback.status).toBe(400);
  });
});

describe('hostile return paths', () => {
  test('an encoded double slash stays a same-origin path', async () => {
    const { deps, app } = await setup();
    const posted = await app.request('/auth/mock', mockPost({ email: 'a@x.com', return: '/%2F%2Fevil' }));
    const location = posted.headers.get('location')!;
    expect(location).toBe('/%2F%2Fevil');
    expect(new URL(location, BASE).origin).toBe(BASE);
    const handoff = await app.request(`/auth/handoff?return=${encodeURIComponent('/%2F%2Fevil')}`, {
      headers: { cookie: await sessionCookie(deps) },
    });
    const back = new URL(handoff.headers.get('location')!).searchParams.get('return')!;
    expect(back).toBe('/%2F%2Fevil');
    expect(new URL(back, CONTENT).origin).toBe(CONTENT);
  });

  test('a nested return through the handoff ends at / on the content origin', async () => {
    const { deps, app } = await setup();
    const nested = '/auth/handoff?return=//evil';
    const posted = await app.request('/auth/mock', mockPost({ email: 'a@x.com', return: nested }));
    expect(posted.headers.get('location')).toBe(nested);
    const handoff = await app.request(nested, { headers: { cookie: await sessionCookie(deps) } });
    const location = new URL(handoff.headers.get('location')!);
    expect(location.origin).toBe(CONTENT);
    expect(location.searchParams.get('return')).toBe('/');
  });
});
