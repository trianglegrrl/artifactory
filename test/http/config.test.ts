import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { ConfigError, loadConfig } from '../../src/http/config';

const S1 = 'a'.repeat(32);
const S2 = 'b'.repeat(32);
const COLON_SECRET = `${'c'.repeat(16)}:${'d'.repeat(16)}`;

const good = {
  BASE_URL: 'http://localhost:8787', CONTENT_URL: 'http://127.0.0.1:8788',
  AUTH_MODE: 'mock', ALLOWED_EMAILS: 'A@x.com, b@x.com', ALLOWED_ACCOUNTS: 'a@x.com',
  SESSION_SECRET: 's'.repeat(32), MACHINE_SECRETS: `laptop:${COLON_SECRET},desk:${S2}`,
};
test('parses lists and machine secrets', () => {
  const c = loadConfig(good);
  expect(c.allowedEmails).toEqual(['a@x.com', 'b@x.com']);
  expect(c.machines).toEqual([{ name: 'laptop', secret: COLON_SECRET }, { name: 'desk', secret: S2 }]);
  expect(c.cdnAllowlist).toContain('cdn.jsdelivr.net');
});
test('names every missing value', () => {
  expect(() => loadConfig({})).toThrow(/BASE_URL.*CONTENT_URL.*ALLOWED_EMAILS/s);
});
test('rejects mock mode off localhost', () => {
  expect(() => loadConfig({ ...good, BASE_URL: 'https://a.example' })).toThrow(/mock/);
});
test('requires Google credentials in google mode', () => {
  expect(() => loadConfig({ ...good, AUTH_MODE: 'google' })).toThrow(/GOOGLE_CLIENT_ID/);
});
test('rejects a short session secret', () => {
  expect(() => loadConfig({ ...good, SESSION_SECRET: 'short' })).toThrow(/32/);
});
test('rejects equal origins', () => {
  expect(() => loadConfig({ ...good, CONTENT_URL: good.BASE_URL })).toThrow(/differ/);
});
test('defaults the CDN allowlist to the six known hosts', () => {
  expect(loadConfig(good).cdnAllowlist).toEqual([
    'cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com',
    'esm.sh', 'fonts.googleapis.com', 'fonts.gstatic.com',
  ]);
});
test('CDN_ALLOWLIST replaces the default list', () => {
  const c = loadConfig({ ...good, CDN_ALLOWLIST: 'a.example, b.example' });
  expect(c.cdnAllowlist).toEqual(['a.example', 'b.example']);
});
test('names MACHINE_SECRETS and ALLOWED_ACCOUNTS when missing', () => {
  const { MACHINE_SECRETS: _m, ALLOWED_ACCOUNTS: _a, ...rest } = good;
  expect(() => loadConfig(rest)).toThrow(/ALLOWED_ACCOUNTS.*MACHINE_SECRETS/s);
  expect(() => loadConfig({ ...good, MACHINE_SECRETS: '' })).toThrow(/MACHINE_SECRETS/);
  expect(() => loadConfig({ ...good, MACHINE_SECRETS: ' , ' })).toThrow(/MACHINE_SECRETS/);
});
test.each(['nocolon', `:${S1}`, 'name:', `ok:${S1},bad`])('rejects malformed machine entry %s', (entry) => {
  expect(() => loadConfig({ ...good, MACHINE_SECRETS: entry })).toThrow(/MACHINE_SECRETS/);
});
test('accepts a missing AUTH_MODE as google and rejects unknown modes', () => {
  const { AUTH_MODE: _x, ...rest } = good;
  expect(() => loadConfig(rest)).toThrow(/GOOGLE_CLIENT_ID/);
  const c = loadConfig({ ...rest, GOOGLE_CLIENT_ID: 'i', GOOGLE_CLIENT_SECRET: 's' });
  expect(c.authMode).toBe('google');
  expect(() => loadConfig({ ...good, AUTH_MODE: 'oauth' })).toThrow(/AUTH_MODE/);
});
/** Returns the message loadConfig throws for `env`, failing the test when it does not throw. */
function errorFor(env: Record<string, string>): Error {
  try {
    loadConfig(env);
  } catch (err) {
    return err as Error;
  }
  throw new Error('loadConfig accepted the settings.');
}
test('rejects a short machine secret and names its position, not its name or secret', () => {
  const err = errorFor({ ...good, MACHINE_SECRETS: `laptop:${S1},desk:shortsecret` });
  expect(err.message).toMatch(/MACHINE_SECRETS entry 2 .*32/);
  expect(err.message).not.toContain('shortsecret');
  expect(err.message).not.toContain('desk');
});
test('rejects duplicate machine names and duplicate secrets by position, without echoing either', () => {
  const dupName = errorFor({ ...good, MACHINE_SECRETS: `laptop:${S1},laptop:${S2}` });
  expect(dupName.message).toMatch(/MACHINE_SECRETS entry 2 .*entry 1/);
  expect(dupName.message).not.toContain('laptop');
  const dupSecret = errorFor({ ...good, MACHINE_SECRETS: `laptop:${S1},desk:${S1}` });
  expect(dupSecret.message).toMatch(/MACHINE_SECRETS entry 2 .*entry 1/);
  expect(dupSecret.message).not.toContain(S1);
});
test('does not echo a malformed machine entry', () => {
  const entry = 'justasecretwithnocolonxxxxxxxxxxxxxxxxxxxx';
  const err = errorFor({ ...good, MACHINE_SECRETS: `laptop:${S1},${entry}` });
  expect(err.message).toMatch(/MACHINE_SECRETS entry 2/);
  expect(err.message).not.toContain(entry);
});
test('names settings, never their values, for bad URLs and auth modes', () => {
  const badUrl = errorFor({ ...good, BASE_URL: 'not a url secretish' });
  expect(badUrl.message).toContain('BASE_URL');
  expect(badUrl.message).not.toContain('secretish');
  const badMode = errorFor({ ...good, AUTH_MODE: 'oauthsecretish' });
  expect(badMode.message).toContain('AUTH_MODE');
  expect(badMode.message).not.toContain('oauthsecretish');
});
test('throws ConfigError for every problem', () => {
  for (const env of [{}, { ...good, BASE_URL: 'nope' }, { ...good, AUTH_MODE: 'x' }, { ...good, MACHINE_SECRETS: 'x' }]) {
    const err = errorFor(env);
    expect(err).toBeInstanceOf(ConfigError);
    expect(err.name).toBe('ConfigError');
  }
});
test('treats whitespace-only required values as missing', () => {
  expect(() => loadConfig({ ...good, BASE_URL: '   ' })).toThrow(/Missing.*BASE_URL/);
});
test('reports machine problems together with other problems', () => {
  expect(() => loadConfig({ ...good, SESSION_SECRET: 'short', MACHINE_SECRETS: 'desk:tiny' }))
    .toThrow(/SESSION_SECRET.*entry 1|entry 1.*SESSION_SECRET/s);
});
test.each(['change-me', 'CHANGE-ME', 'Example', 'example'])('rejects a session secret containing the placeholder word %s', (word) => {
  const err = errorFor({ ...good, SESSION_SECRET: `${word}${'s'.repeat(32)}` });
  expect(err.message).toMatch(/SESSION_SECRET .*placeholder/);
  expect(err.message).not.toContain(word);
});
test('rejects a machine secret containing a placeholder word and names only its position', () => {
  const secret = `change-me-${'m'.repeat(32)}`;
  const err = errorFor({ ...good, MACHINE_SECRETS: `laptop:${S1},desk:${secret}` });
  expect(err.message).toMatch(/MACHINE_SECRETS entry 2 .*placeholder/);
  expect(err.message).not.toContain(secret);
  expect(err.message).not.toContain('desk');
});
test.each([['.env.example'], ['.dev.vars.example']])('%s leaves both secrets empty so startup fails until they are set', (file) => {
  const lines = readFileSync(file, 'utf8').split('\n');
  expect(lines).toContain('SESSION_SECRET=');
  expect(lines).toContain('MACHINE_SECRETS=');
});
test('stores the origin of URLs that end in a slash', () => {
  const c = loadConfig({ ...good, BASE_URL: 'http://localhost:8787/', CONTENT_URL: 'http://127.0.0.1:8788/' });
  expect(c.baseUrl).toBe('http://localhost:8787');
  expect(c.contentUrl).toBe('http://127.0.0.1:8788');
});
test.each([
  ['BASE_URL', 'http://localhost:8787/app'],
  ['CONTENT_URL', 'http://127.0.0.1:8788/x/'],
  ['CONTENT_URL', 'http://127.0.0.1:8788/?q=1'],
  ['CONTENT_URL', 'http://127.0.0.1:8788/#top'],
  ['CONTENT_URL', 'http://user:pw@127.0.0.1:8788'],
])('rejects %s with a path, query, fragment, or credentials (%s)', (name, value) => {
  const err = errorFor({ ...good, [name]: value });
  expect(err.message).toContain(name);
  expect(err.message).toMatch(/origin/);
  expect(err.message).not.toContain('pw');
});
test.each([['BASE_URL'], ['CONTENT_URL']])('rejects a non-local http origin in %s', (name) => {
  const env = { ...good, AUTH_MODE: 'google', GOOGLE_CLIENT_ID: 'i', GOOGLE_CLIENT_SECRET: 's',
    BASE_URL: 'https://a.example', CONTENT_URL: 'https://b.example', [name]: 'http://box.ts.net' };
  const err = errorFor(env);
  expect(err.message).toMatch(new RegExp(`${name} must use https`));
});
test('accepts https origins and http on localhost or 127.0.0.1', () => {
  const env = { ...good, AUTH_MODE: 'google', GOOGLE_CLIENT_ID: 'i', GOOGLE_CLIENT_SECRET: 's' };
  expect(loadConfig({ ...env, BASE_URL: 'https://a.example', CONTENT_URL: 'https://b.example:8443/' }).contentUrl)
    .toBe('https://b.example:8443');
  expect(loadConfig(good).baseUrl).toBe('http://localhost:8787');
});
test('accepts host names and wildcard host names in CDN_ALLOWLIST', () => {
  const c = loadConfig({ ...good, CDN_ALLOWLIST: 'cdn.jsdelivr.net, *.example-cdn.com, localhost' });
  expect(c.cdnAllowlist).toEqual(['cdn.jsdelivr.net', '*.example-cdn.com', 'localhost']);
});
test.each(['evil.com; script-src *', 'https://a.com', 'a.com/path', "'unsafe-inline'", 'a.*.com', 'a .com'])(
  'rejects the CDN_ALLOWLIST entry %s without echoing it', (entry) => {
    const err = errorFor({ ...good, CDN_ALLOWLIST: `cdn.jsdelivr.net,${entry}` });
    expect(err.message).toMatch(/CDN_ALLOWLIST entry 2/);
    expect(err.message).not.toContain(entry);
  });
