import { Google, decodeIdToken } from 'arctic';
import type { Config } from './config';

export interface GoogleClient {
  authUrl(state: string, codeVerifier: string): URL;
  exchange(code: string, codeVerifier: string): Promise<{ email: string; emailVerified: boolean }>;
}

const SCOPES = ['openid', 'email'];

/** Builds a Google OAuth client that uses PKCE and redirects to `${baseUrl}/auth/callback`. */
export function createGoogleClient(config: Config): GoogleClient {
  if (!config.googleClientId) throw new Error('GOOGLE_CLIENT_ID is required for Google login.');
  if (!config.googleClientSecret) throw new Error('GOOGLE_CLIENT_SECRET is required for Google login.');
  const redirectUri = `${config.baseUrl.replace(/\/+$/, '')}/auth/callback`;
  const google = new Google(config.googleClientId, config.googleClientSecret, redirectUri);
  return {
    authUrl: (state, codeVerifier) => google.createAuthorizationURL(state, codeVerifier, SCOPES),
    async exchange(code, codeVerifier) {
      const tokens = await google.validateAuthorizationCode(code, codeVerifier);
      // The ID token arrives directly from Google's token endpoint over TLS, so OpenID Connect
      // (Core 1.0, section 3.1.3.7) lets the client trust its claims without checking the signature.
      const claims = decodeIdToken(tokens.idToken()) as Record<string, unknown>;
      if (typeof claims.email !== 'string' || claims.email === '') {
        throw new Error('The Google ID token has no email claim.');
      }
      return { email: claims.email, emailVerified: claims.email_verified === true };
    },
  };
}
