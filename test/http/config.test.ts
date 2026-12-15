import { expect, test } from 'vitest';
import { loadConfig } from '../../src/http/config';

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
test('rejects a short machine secret and names the machine, not the secret', () => {
  const run = () => loadConfig({ ...good, MACHINE_SECRETS: `laptop:${S1},desk:shortsecret` });
  expect(run).toThrow(/desk/);
  expect(run).toThrow(/32/);
  expect(run).not.toThrow(/shortsecret/);
});
test('rejects duplicate machine names and duplicate secrets without echoing secrets', () => {
  const dupName = () => loadConfig({ ...good, MACHINE_SECRETS: `laptop:${S1},laptop:${S2}` });
  expect(dupName).toThrow(/MACHINE_SECRETS.*laptop/s);
  const dupSecret = () => loadConfig({ ...good, MACHINE_SECRETS: `laptop:${S1},desk:${S1}` });
  expect(dupSecret).toThrow(/MACHINE_SECRETS/);
  expect(dupSecret).not.toThrow(new RegExp(S1));
});
test('treats whitespace-only required values as missing', () => {
  expect(() => loadConfig({ ...good, BASE_URL: '   ' })).toThrow(/Missing.*BASE_URL/);
});
test('reports machine problems together with other problems', () => {
  expect(() => loadConfig({ ...good, SESSION_SECRET: 'short', MACHINE_SECRETS: 'desk:tiny' }))
    .toThrow(/SESSION_SECRET.*desk|desk.*SESSION_SECRET/s);
});
