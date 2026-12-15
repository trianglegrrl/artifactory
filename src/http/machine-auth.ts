import { AuthError, ForbiddenError, ValidationError } from '../core/errors';
import type { Actor } from '../core/types';
import type { Config } from './config';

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

const MAX_HOSTNAME = 255;
const MAX_DIRECTORY = 1024;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

function cleanHeader(label: string, value: string | undefined, max: number): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (text.length > max) throw new ValidationError(`${label} must be at most ${max} characters.`);
  if (CONTROL_CHARS.test(text)) throw new ValidationError(`${label} must not contain control characters.`);
  return text;
}

export function actorFor(
  config: Config, machine: string, account: string | undefined, hostname?: string, directory?: string,
): Actor {
  const name = account?.trim().toLowerCase();
  if (!name) throw new AuthError('Send the X-Artifactory-Account header with the account you act for.');
  if (!config.allowedAccounts.includes(name)) {
    throw new ForbiddenError('This account is not allowed on this server.');
  }
  const host = cleanHeader('X-Artifactory-Hostname', hostname, MAX_HOSTNAME);
  const dir = cleanHeader('X-Artifactory-Directory', directory, MAX_DIRECTORY);
  return { account: name, machine, ...(host ? { hostname: host } : {}), ...(dir ? { directory: dir } : {}) };
}
