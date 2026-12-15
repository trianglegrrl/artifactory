import { Hono, type Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { html } from 'hono/html';
import { generateCodeVerifier } from 'arctic';
import type { GoogleClient } from './google';
import type { AppDeps } from './management';
import {
  SESSION_TTL_SECONDS, clearCookie, cookieName, requireSameOrigin, requireSession, safeReturn, setCookie, type SessionEnv,
} from './session';
import { sign, verify } from './tokens';

const OAUTH_TTL_SECONDS = 10 * 60;
const HANDOFF_TTL_SECONDS = 60;
const REFUSED = 'This Google account is not allowed.';

type OAuthState = { state: string; verifier: string; return: string };

function randomToken(bytes: number): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  let binary = '';
  for (const b of raw) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** Compares two strings in time that depends only on their lengths. */
function sameString(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ (b.charCodeAt(i) | 0);
  return diff === 0;
}

function page(title: string, body: ReturnType<typeof html>) {
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title></head><body>${body}</body></html>`;
}

function refusal(c: Context, message: string) {
  return c.html(page('Sign-in refused', html`<h1>Sign-in refused</h1><p>${message}</p>`), 403);
}

function mockForm(c: Context, emails: string[], ret: string) {
  const buttons = emails.map((email) => html`<button type="submit" name="email" value="${email}">${email}</button>`);
  return c.html(page('Sign in (mock)', html`<h1>Sign in (mock)</h1>
<p>Mock login is on. Choose an allowlisted account.</p>
<form method="post" action="/auth/mock"><input type="hidden" name="return" value="${ret}">${buttons}</form>`));
}

async function startSession(c: Context, deps: AppDeps, email: string): Promise<void> {
  const token = await sign(deps.config.sessionSecret, 'session', { email }, SESSION_TTL_SECONDS, deps.now());
  setCookie(c, cookieName('session', deps.config.baseUrl), token, SESSION_TTL_SECONDS, deps.config.baseUrl);
}

async function startGoogleLogin(c: Context, deps: AppDeps, google: GoogleClient, ret: string) {
  const oauth: OAuthState = { state: randomToken(32), verifier: generateCodeVerifier(), return: ret };
  const token = await sign(deps.config.sessionSecret, 'oauth', oauth, OAUTH_TTL_SECONDS, deps.now());
  setCookie(c, cookieName('oauth', deps.config.baseUrl), token, OAUTH_TTL_SECONDS, deps.config.baseUrl);
  return c.redirect(google.authUrl(oauth.state, oauth.verifier).href, 302);
}

async function exchangeCode(google: GoogleClient, code: string, verifier: string) {
  try {
    return await google.exchange(code, verifier);
  } catch (err) {
    // Log only the error class: messages and causes can carry codes or token endpoint responses.
    console.error('Google code exchange failed:', err instanceof Error ? err.name : 'unknown error');
    return null;
  }
}

async function handleCallback(c: Context, deps: AppDeps, google: GoogleClient) {
  const name = cookieName('oauth', deps.config.baseUrl);
  const cookie = getCookie(c, name);
  clearCookie(c, name, deps.config.baseUrl);
  const oauth = cookie ? await verify<OAuthState>(deps.config.sessionSecret, 'oauth', cookie, deps.now()) : null;
  const code = c.req.query('code');
  const state = c.req.query('state');
  if (!oauth || typeof oauth.state !== 'string' || !code || !state || !sameString(state, oauth.state)) {
    return c.text('Sign-in failed: the login request expired or did not match. Start again from the login page.', 400);
  }
  const identity = await exchangeCode(google, code, oauth.verifier);
  if (!identity) return c.text('Sign-in failed: Google did not accept the login code. Start again.', 400);
  const email = identity.email.toLowerCase();
  if (identity.emailVerified !== true || !deps.config.allowedEmails.includes(email)) return refusal(c, REFUSED);
  await startSession(c, deps, email);
  return c.redirect(safeReturn(oauth.return), 302);
}

async function handleMockLogin(c: Context, deps: AppDeps) {
  const form = await c.req.parseBody();
  const email = typeof form.email === 'string' ? form.email.trim().toLowerCase() : '';
  if (!deps.config.allowedEmails.includes(email)) return refusal(c, 'This email is not on the allowlist.');
  await startSession(c, deps, email);
  return c.redirect(safeReturn(typeof form.return === 'string' ? form.return : undefined), 303);
}

async function handleHandoff(c: Context<SessionEnv>, deps: AppDeps) {
  const payload = { email: c.var.email, nonce: randomToken(32) };
  const code = await sign(deps.config.sessionSecret, 'handoff', payload, HANDOFF_TTL_SECONDS, deps.now());
  const target = new URL(`${deps.config.contentUrl.replace(/\/+$/, '')}/auth/accept`);
  target.searchParams.set('code', code);
  target.searchParams.set('return', safeReturn(c.req.query('return')));
  return c.redirect(target.href, 302);
}

/** Routes under /auth: login (mock or Google), callback, logout, the signed-out page, and the handoff to the content origin. */
export function loginRoutes(deps: AppDeps, google: GoogleClient | undefined): Hono {
  const { config } = deps;
  const sameOrigin = requireSameOrigin(config.baseUrl);
  const auth = new Hono();
  auth.use('*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });

  auth.get('/login', (c) => {
    const ret = safeReturn(c.req.query('return'));
    if (config.authMode === 'mock') return mockForm(c, config.allowedEmails, ret);
    if (!google) throw new Error('Google login has no client.');
    return startGoogleLogin(c, deps, google, ret);
  });
  if (config.authMode === 'mock') {
    auth.post('/mock', sameOrigin, (c) => handleMockLogin(c, deps));
  } else {
    auth.get('/callback', (c) => {
      if (!google) throw new Error('Google login has no client.');
      return handleCallback(c, deps, google);
    });
  }
  auth.post('/logout', sameOrigin, (c) => {
    clearCookie(c, cookieName('session', config.baseUrl), config.baseUrl);
    return c.redirect(`${config.contentUrl.replace(/\/+$/, '')}/auth/clear`, 303);
  });
  // Logout ends here, not on /auth/login: under Google, /auth/login would sign the viewer straight back in.
  auth.get('/signed-out', (c) => c.html(page('Signed out', html`<h1>Signed out.</h1><p><a href="/auth/login">Sign in</a></p>`)));
  auth.get('/handoff', requireSession(deps), (c) => handleHandoff(c, deps));
  return auth;
}
