import { describe, expect, test } from 'vitest';
import { sign, verify, verifyWithExpiry } from '../../src/http/tokens';

const secret = 's'.repeat(32);
const now = new Date('2026-01-02T03:04:05.000Z');
const later = (s: number) => new Date(now.getTime() + s * 1000);

describe('tokens', () => {
  test('verifyWithExpiry returns the payload and the expiry the token was signed with', async () => {
    const token = await sign(secret, 'handoff', { nonce: 'n' }, 60, now);
    expect(await verifyWithExpiry(secret, 'handoff', token, later(30))).toEqual({ payload: { nonce: 'n' }, expiresAt: later(60) });
    expect(await verifyWithExpiry(secret, 'handoff', token, later(60))).toBeNull();
    expect(await verifyWithExpiry(secret, 'session', token, now)).toBeNull();
  });
  test('verifies with the same secret and purpose', async () => {
    const token = await sign(secret, 'session', { email: 'a@x.com' }, 60, now);
    expect(await verify(secret, 'session', token, later(30))).toEqual({ email: 'a@x.com' });
  });
  test('fails with another purpose', async () => {
    const token = await sign(secret, 'session', { a: 1 }, 60, now);
    expect(await verify(secret, 'content', token, now)).toBeNull();
  });
  test('fails with another secret', async () => {
    const token = await sign(secret, 'session', { a: 1 }, 60, now);
    expect(await verify('t'.repeat(32), 'session', token, now)).toBeNull();
  });
  test('fails when one character changes', async () => {
    const token = await sign(secret, 'session', { a: 1 }, 60, now);
    for (const i of [0, Math.floor(token.length / 2), token.length - 1]) {
      const flipped = token.slice(0, i) + (token[i] === 'A' ? 'B' : 'A') + token.slice(i + 1);
      expect(await verify(secret, 'session', flipped, now)).toBeNull();
    }
  });
  test('fails after expiry', async () => {
    const token = await sign(secret, 'session', { a: 1 }, 60, now);
    expect(await verify(secret, 'session', token, later(60))).toBeNull();
  });
  test('rejects malformed tokens', async () => {
    expect(await verify(secret, 'session', '', now)).toBeNull();
    expect(await verify(secret, 'session', 'a.b', now)).toBeNull();
    expect(await verify(secret, 'session', '%%%.1.%%%', now)).toBeNull();
  });
  test('rejects a MAC whose unused padding bits differ', async () => {
    const token = await sign(secret, 'session', { a: 1 }, 60, now);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = token.at(-1)!;
    const twin = alphabet[alphabet.indexOf(last) ^ 1]!;
    expect(await verify(secret, 'session', token.slice(0, -1) + twin, now)).toBeNull();
  });
  test('rejects an expiry with leading zeros', async () => {
    const token = await sign(secret, 'session', { a: 1 }, 60, now);
    expect(await verify(secret, 'session', `0${token}`, now)).toBeNull();
  });
  test('rejects characters outside the token alphabet', async () => {
    const token = await sign(secret, 'session', { a: 1 }, 60, now);
    expect(await verify(secret, 'session', `${token}=`, now)).toBeNull();
    expect(await verify(secret, 'session', ` ${token}`, now)).toBeNull();
  });
});
