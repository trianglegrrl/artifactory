export type Purpose = 'session' | 'content' | 'handoff' | 'oauth';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const padded = text.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  try {
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function hmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

/** The MAC covers the purpose, the expiry, and the payload, so none can change without breaking it. */
function macInput(purpose: Purpose, expiry: number, body: string): Uint8Array {
  return encoder.encode(`${purpose}\n${expiry}\n${body}`);
}

/** Returns `<expiry seconds>.<base64url payload>.<base64url MAC>`. */
export async function sign(
  secret: string, purpose: Purpose, payload: object, ttlSeconds: number, now: Date,
): Promise<string> {
  const expiry = Math.floor(now.getTime() / 1000) + ttlSeconds;
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const mac = await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), macInput(purpose, expiry, body) as BufferSource);
  return `${expiry}.${body}.${toBase64Url(new Uint8Array(mac))}`;
}

/** Returns the payload, or null for any token that is malformed, forged, for another purpose, or expired. */
export async function verify<T>(secret: string, purpose: Purpose, token: string, now: Date): Promise<T | null> {
  return (await verifyWithExpiry<T>(secret, purpose, token, now))?.payload ?? null;
}

/** Like verify, and also returns the expiry the token was signed with. */
export async function verifyWithExpiry<T>(
  secret: string, purpose: Purpose, token: string, now: Date,
): Promise<{ payload: T; expiresAt: Date } | null> {
  if (!/^[0-9A-Za-z_.-]+$/.test(token)) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !/^(0|[1-9]\d{0,14})$/.test(parts[0]!)) return null;
  const [expiryText, body, macText] = parts as [string, string, string];
  const expiry = Number(expiryText);
  const mac = fromBase64Url(macText);
  const bodyBytes = fromBase64Url(body);
  // Re-encoding rejects non-canonical forms, such as set padding bits, that decode to the same bytes.
  if (!mac || !bodyBytes || toBase64Url(mac) !== macText || toBase64Url(bodyBytes) !== body) return null;
  const ok = await crypto.subtle.verify(
    'HMAC', await hmacKey(secret, 'verify'), mac as BufferSource, macInput(purpose, expiry, body) as BufferSource,
  );
  if (!ok || now.getTime() / 1000 >= expiry) return null;
  try {
    return { payload: JSON.parse(decoder.decode(bodyBytes)) as T, expiresAt: new Date(expiry * 1000) };
  } catch {
    return null;
  }
}
