import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie as setHonoCookie } from 'hono/cookie';
import type { AppDeps } from './management';
import { verify } from './tokens';

export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

export type SessionEnv = { Variables: { email: string } };

const MAX_RETURN_LENGTH = 2048;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/** Returns `value` when it is a same-origin path (one leading '/', no backslash or control character), else '/'. */
export function safeReturn(value: string | undefined): string {
  if (!value || value.length > MAX_RETURN_LENGTH) return '/';
  if (!value.startsWith('/') || value.startsWith('//')) return '/';
  if (value.includes('\\') || CONTROL_CHARS.test(value)) return '/';
  return value;
}

function isLocalOrigin(origin: string): boolean {
  const { hostname } = new URL(origin);
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

/**
 * Returns the cookie name for `origin`. Origins that get Secure cookies (every origin except
 * localhost and 127.0.0.1) use the `__Host-` prefix, which makes the browser refuse the cookie
 * unless it is Secure, host-only, and on Path=/. Local origins keep the plain name.
 */
export function cookieName(base: 'session' | 'content' | 'oauth', origin: string): string {
  const name = `artifactory_${base}`;
  return isLocalOrigin(origin) ? name : `__Host-${name}`;
}

/**
 * Sets a host-only, HttpOnly, SameSite=Lax cookie on Path=/. `origin` is the configured origin
 * that serves the cookie (not the request's Host header, which a proxy may rewrite); the cookie
 * is Secure unless that origin is localhost or 127.0.0.1.
 */
export function setCookie(c: Context, name: string, token: string, maxAgeSeconds: number, origin: string): void {
  setHonoCookie(c, name, token, {
    path: '/', httpOnly: true, sameSite: 'Lax', secure: !isLocalOrigin(origin), maxAge: maxAgeSeconds,
  });
}

export function clearCookie(c: Context, name: string, origin: string): void {
  setCookie(c, name, '', 0, origin);
}

/** Returns the signed-in email, or null for a missing, forged, expired, wrong-purpose, or no-longer-allowed session. */
export async function sessionEmail(c: Context, deps: AppDeps): Promise<string | null> {
  const token = getCookie(c, cookieName('session', deps.config.baseUrl));
  if (!token) return null;
  const payload = await verify<{ email?: unknown }>(deps.config.sessionSecret, 'session', token, deps.now());
  const email = payload?.email;
  if (typeof email !== 'string' || !deps.config.allowedEmails.includes(email)) return null;
  return email;
}

/** Sets `c.var.email`, or sends GET requests to the login page and answers other methods with 401. */
export function requireSession(deps: AppDeps): MiddlewareHandler<SessionEnv> {
  return async (c, next) => {
    const email = await sessionEmail(c, deps);
    if (email) {
      c.set('email', email);
      await next();
      return;
    }
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return c.text('Sign in first.', 401);
    const url = new URL(c.req.url);
    const target = safeReturn(url.pathname + url.search);
    return c.redirect(`/auth/login?return=${encodeURIComponent(target)}`, 302);
  };
}

/** Answers 403 to any POST whose Origin header is missing or differs from `origin`. */
export function requireSameOrigin(origin: string): MiddlewareHandler {
  const expected = new URL(origin).origin;
  return async (c, next) => {
    if (c.req.method === 'POST' && c.req.header('origin') !== expected) {
      return c.text('This request must come from the Artifactory page itself.', 403);
    }
    await next();
  };
}
