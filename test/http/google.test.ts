import { afterEach, describe, expect, test, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createGoogleClient } from '../../src/http/google';
import { loadConfig } from '../../src/http/config';
import { baseEnv } from './helpers';

const config = loadConfig({
  ...baseEnv, AUTH_MODE: 'google', GOOGLE_CLIENT_ID: 'client-123', GOOGLE_CLIENT_SECRET: 'not-a-real-secret',
});
const b64url = (data: string | Buffer) => Buffer.from(data).toString('base64url');
const GOOD_CLAIMS = { iss: 'https://accounts.google.com', aud: 'client-123' };
const idToken = (claims: object) =>
  `${b64url(JSON.stringify({ alg: 'RS256' }))}.${b64url(JSON.stringify({ ...GOOD_CLAIMS, ...claims }))}.c2ln`;
const answerWith = (claims: object) => vi.stubGlobal('fetch', vi.fn(async () => Response.json({
  access_token: 'at', token_type: 'Bearer', id_token: idToken(claims),
})));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createGoogleClient', () => {
  test('authUrl carries the client id, the redirect URI, and a PKCE challenge', () => {
    const verifier = 'v'.repeat(43);
    const url = createGoogleClient(config).authUrl('state-1', verifier);
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('client_id')).toBe('client-123');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:8787/auth/callback');
    expect(url.searchParams.get('state')).toBe('state-1');
    expect(url.searchParams.get('scope')).toBe('openid email');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(verifier).digest('base64url'));
  });

  test('exchange returns the email and verification flag from the ID token', async () => {
    const requests: Request[] = [];
    vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
      requests.push(request);
      return Response.json({
        access_token: 'at', token_type: 'Bearer', expires_in: 3600,
        id_token: idToken({ email: 'a@x.com', email_verified: true }),
      });
    }));
    const result = await createGoogleClient(config).exchange('the-code', 'the-verifier');
    expect(result).toEqual({ email: 'a@x.com', emailVerified: true });
    expect(requests[0]!.url).toBe('https://oauth2.googleapis.com/token');
    const body = new URLSearchParams(await requests[0]!.text());
    expect(body.get('code')).toBe('the-code');
    expect(body.get('code_verifier')).toBe('the-verifier');
  });

  test('exchange reports an unverified email as unverified', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      access_token: 'at', token_type: 'Bearer', id_token: idToken({ email: 'a@x.com', email_verified: 'true' }),
    })));
    expect(await createGoogleClient(config).exchange('c', 'v')).toEqual({ email: 'a@x.com', emailVerified: false });
  });

  test('exchange rejects an ID token without an email', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      access_token: 'at', token_type: 'Bearer', id_token: idToken({ sub: '1' }),
    })));
    await expect(createGoogleClient(config).exchange('c', 'v')).rejects.toThrow('email');
  });

  test('exchange accepts the issuer without a scheme', async () => {
    answerWith({ iss: 'accounts.google.com', email: 'a@x.com', email_verified: true });
    expect(await createGoogleClient(config).exchange('c', 'v')).toEqual({ email: 'a@x.com', emailVerified: true });
  });

  test.each([
    ['a foreign issuer', { iss: 'https://evil.example' }],
    ['no issuer', { iss: undefined }],
    ['a foreign audience', { aud: 'other-client' }],
    ['an audience list', { aud: ['client-123', 'other-client'] }],
  ])('exchange rejects an ID token with %s', async (_, claims) => {
    answerWith({ email: 'a@x.com', email_verified: true, ...claims });
    await expect(createGoogleClient(config).exchange('c', 'v')).rejects.toThrow();
  });

  test('refuses to build a client without Google credentials', () => {
    expect(() => createGoogleClient({ ...config, googleClientSecret: undefined })).toThrow('GOOGLE_CLIENT_SECRET');
  });
});
