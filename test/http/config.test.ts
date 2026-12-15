import { expect, test } from 'vitest';
import { loadConfig } from '../../src/http/config';

const good = {
  BASE_URL: 'http://localhost:8787', CONTENT_URL: 'http://127.0.0.1:8788',
  AUTH_MODE: 'mock', ALLOWED_EMAILS: 'A@x.com, b@x.com', ALLOWED_ACCOUNTS: 'a@x.com',
  SESSION_SECRET: 's'.repeat(32), MACHINE_SECRETS: 'laptop:abc:def,desk:xyz',
};
test('parses lists and machine secrets', () => {
  const c = loadConfig(good);
  expect(c.allowedEmails).toEqual(['a@x.com', 'b@x.com']);
  expect(c.machines).toEqual([{ name: 'laptop', secret: 'abc:def' }, { name: 'desk', secret: 'xyz' }]);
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
