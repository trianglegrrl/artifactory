import type { Context, MiddlewareHandler } from 'hono';
import { ZodError } from 'zod';
import { HTTPException } from 'hono/http-exception';
import { AuthError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../core/errors';

type Status = 200 | 400 | 401 | 403 | 404 | 409 | 413 | 500;

export function ok<T>(c: Context, data: T): Response {
  return c.json({ success: true, data, error: null }, 200);
}

export function fail(c: Context, status: Exclude<Status, 200>, error: string): Response {
  return c.json({ success: false, data: null, error }, status);
}

/** Describes the first problem in one sentence. */
export function zodMessage(err: ZodError): string {
  const issue = err.issues[0];
  if (issue?.code === 'unrecognized_keys') {
    return `Unknown field ${issue.keys.map((k) => `"${[...issue.path, k].join('.')}"`).join(', ')}.`;
  }
  const field = issue?.path.join('.') || 'body';
  return `Invalid ${field}: ${issue?.message ?? 'invalid value'}.`;
}

/** Maps a thrown error to an envelope response; unknown errors are logged and hidden. */
export function errorResponse(c: Context, err: unknown): Response {
  if (err instanceof ZodError) return fail(c, 400, zodMessage(err));
  if (err instanceof ValidationError) return fail(c, 400, err.message);
  if (err instanceof ForbiddenError) return fail(c, 403, err.message);
  if (err instanceof AuthError) return fail(c, 401, err.message);
  if (err instanceof NotFoundError) return fail(c, 404, err.message);
  if (err instanceof ConflictError) return fail(c, 409, err.message);
  if (err instanceof HTTPException) {
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    return c.json({ success: false, data: null, error: status === 500 ? 'Internal error' : err.message }, status as 400);
  }
  console.error('Unhandled error:', err);
  return fail(c, 500, 'Internal error');
}

/**
 * Sets the headers every management response carries; sets no CORS header. It sets them after the handler
 * runs, so they also reach a Response a handler builds itself, such as the MCP handler's.
 */
export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Cross-Origin-Resource-Policy', 'same-origin');
  // Not no-referrer: a browser then sends `Origin: null` on form POSTs, and the same-origin check refuses them.
  c.header('Referrer-Policy', 'same-origin');
};

/**
 * Adds a strict Content-Security-Policy to HTML responses. It sets no script-src, so default-src 'none'
 * blocks all script. form-action also lists the content origin because Chrome applies it to redirects, and Log out redirects there.
 */
export function htmlPolicy(contentUrl: string): MiddlewareHandler {
  const policy = [
    "default-src 'none'", "style-src 'unsafe-inline'", `form-action 'self' ${new URL(contentUrl).origin}`,
    "base-uri 'none'", "frame-ancestors 'none'",
  ].join('; ');
  return async (c, next) => {
    await next();
    if (c.res.headers.get('content-type')?.startsWith('text/html')) c.header('Content-Security-Policy', policy);
  };
}
