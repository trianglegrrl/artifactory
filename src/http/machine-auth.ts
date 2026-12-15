import { AuthError } from '../core/errors';
import type { Actor } from '../core/types';
import type { Config } from './config';

/** An authenticated caller whose account the server does not allow. */
export class ForbiddenError extends AuthError {
  override name = 'ForbiddenError';
}

const encoder = new TextEncoder();
const REJECTED = 'Authentication failed. Send "Authorization: Bearer <machine secret>".';

async function digest(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ (b[i] ?? 0);
  return diff === 0;
}

function bearerSecret(authorization: string | undefined): string {
  const match = /^Bearer (.+)$/i.exec(authorization ?? '');
  return match?.[1] ?? '';
}

/** Returns the machine name for the presented secret. Checks every machine so timing does not reveal a match. */
export async function machineFor(config: Config, authorization: string | undefined): Promise<string> {
  const presented = await digest(bearerSecret(authorization));
  let found: string | undefined;
  for (const machine of config.machines) {
    const matches = sameBytes(presented, await digest(machine.secret));
    if (matches && found === undefined) found = machine.name;
  }
  if (found === undefined || !authorization) throw new AuthError(REJECTED);
  return found;
}

export function actorFor(
  config: Config, machine: string, account: string | undefined, hostname?: string, directory?: string,
): Actor {
  const name = account?.trim().toLowerCase();
  if (!name) throw new AuthError('Send the X-Artifactory-Account header with the account you act for.');
  if (!config.allowedAccounts.includes(name)) {
    throw new ForbiddenError('This account is not allowed on this server.');
  }
  return { account: name, machine, ...(hostname ? { hostname } : {}), ...(directory ? { directory } : {}) };
}
