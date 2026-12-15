import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppDeps } from './management';
import { fail } from './respond';
import { SESSION_TTL_SECONDS, clearCookie, cookieName, safeReturn, setCookie } from './session';
import { sign, verify } from './tokens';

export type ContentEnv = { Variables: { email: string } };

const BAD_CODE = 'This sign-in link is invalid, expired, or already used. Open the artifact again from Artifactory.';

const trimSlash = (url: string) => url.replace(/\/+$/, '');

/** Returns the viewer's email, or null for a missing, forged, expired, wrong-purpose, or no-longer-allowed cookie. */
export async function contentEmail(c: Context, deps: AppDeps): Promise<string | null> {
  const token = getCookie(c, cookieName('content', deps.config.contentUrl));
  if (!token) return null;
  const payload = await verify<{ email?: unknown }>(deps.config.sessionSecret, 'content', token, deps.now());
  const email = payload?.email;
  if (typeof email !== 'string' || !deps.config.allowedEmails.includes(email)) return null;
  return email;
}

/** Sets `c.var.email`, or sends GET requests to the management handoff and answers other methods with 401. */
export function requirePageViewer(deps: AppDeps): MiddlewareHandler<ContentEnv> {
  return async (c, next) => {
    const email = await contentEmail(c, deps);
    if (email) {
      c.set('email', email);
      await next();
      return;
    }
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return c.text('Sign in first.', 401);
    const url = new URL(c.req.url);
    const target = safeReturn(url.pathname + url.search);
    return c.redirect(`${trimSlash(deps.config.baseUrl)}/auth/handoff?return=${encodeURIComponent(target)}`, 302);
  };
}

/** Like requirePageViewer, but answers every method with a 401 envelope, because page scripts call these routes. */
export function requireDbViewer(deps: AppDeps): MiddlewareHandler<ContentEnv> {
  return async (c, next) => {
    const email = await contentEmail(c, deps);
    if (!email) return fail(c, 401, 'Sign in first: reload the page.');
    c.set('email', email);
    await next();
  };
}

type Handoff = { email?: unknown; nonce?: unknown };

/** Returns the email of a valid, allowlisted, unused handoff code, and marks the code used. */
async function redeem(deps: AppDeps, code: string | undefined): Promise<string | null> {
  if (!code) return null;
  const payload = await verify<Handoff>(deps.config.sessionSecret, 'handoff', code, deps.now());
  if (!payload) return null;
  const { email, nonce } = payload;
  if (typeof email !== 'string' || typeof nonce !== 'string' || nonce === '') return null;
  if (!deps.config.allowedEmails.includes(email)) return null;
  // verify() accepted the token, so its first part is the expiry in whole seconds.
  const expiresAt = new Date(Number(code.split('.')[0]) * 1000).toISOString();
  return (await deps.meta.useCode(nonce, expiresAt)) ? email : null;
}

/** Routes under /auth on the content origin: accept a handoff code, and clear the content cookie. */
export function contentAuthRoutes(deps: AppDeps): Hono {
  const { config } = deps;
  const auth = new Hono();
  auth.use('*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });
  auth.get('/accept', async (c) => {
    const email = await redeem(deps, c.req.query('code'));
    if (!email) return c.text(BAD_CODE, 403);
    const token = await sign(config.sessionSecret, 'content', { email }, SESSION_TTL_SECONDS, deps.now());
    setCookie(c, cookieName('content', config.contentUrl), token, SESSION_TTL_SECONDS, config.contentUrl);
    return c.redirect(safeReturn(c.req.query('return')), 302);
  });
  auth.get('/clear', (c) => {
    clearCookie(c, cookieName('content', config.contentUrl), config.contentUrl);
    return c.redirect(`${trimSlash(config.baseUrl)}/auth/login`, 302);
  });
  return auth;
}
