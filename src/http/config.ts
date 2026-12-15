export type Config = {
  baseUrl: string;
  contentUrl: string;
  authMode: 'google' | 'mock';
  googleClientId?: string;
  googleClientSecret?: string;
  allowedEmails: string[];
  allowedAccounts: string[];
  sessionSecret: string;
  machines: { name: string; secret: string }[];
  cdnAllowlist: string[];
};

type Env = Record<string, string | undefined>;

/** A setting is missing or invalid. Messages name settings and entry positions, never values. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

const REQUIRED = ['BASE_URL', 'CONTENT_URL', 'ALLOWED_EMAILS', 'ALLOWED_ACCOUNTS', 'SESSION_SECRET', 'MACHINE_SECRETS'];
const MIN_SECRET_LENGTH = 32;
const DEFAULT_CDN_ALLOWLIST = [
  'cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com',
  'esm.sh', 'fonts.googleapis.com', 'fonts.gstatic.com',
];

function splitList(value: string | undefined): string[] {
  return (value ?? '').split(',').map((item) => item.trim()).filter((item) => item !== '');
}

type Machine = Config['machines'][number];

function parseMachineEntry(entry: string): Machine | undefined {
  const colon = entry.indexOf(':');
  if (colon <= 0 || colon === entry.length - 1) return undefined;
  return { name: entry.slice(0, colon).trim(), secret: entry.slice(colon + 1).trim() };
}

/** Entries are identified by 1-based position so no parsed text (which may be a secret) reaches a message. */
function checkMachines(machines: Machine[]): string[] {
  const problems: string[] = [];
  const names = new Map<string, number>();
  const secrets = new Map<string, number>();
  machines.forEach(({ name, secret }, i) => {
    const entry = `MACHINE_SECRETS entry ${i + 1}`;
    if (secret.length < MIN_SECRET_LENGTH) {
      problems.push(`${entry} has a secret shorter than ${MIN_SECRET_LENGTH} characters.`);
    }
    const sameName = names.get(name);
    if (sameName !== undefined) problems.push(`${entry} repeats the machine name of entry ${sameName}.`);
    const sameSecret = secrets.get(secret);
    if (sameSecret !== undefined) problems.push(`${entry} repeats the secret of entry ${sameSecret}.`);
    if (sameName === undefined) names.set(name, i + 1);
    if (sameSecret === undefined) secrets.set(secret, i + 1);
  });
  return problems;
}

function parseMachines(value: string | undefined): { machines: Machine[]; problems: string[] } {
  const entries = splitList(value);
  if (entries.length === 0) {
    return { machines: [], problems: ['MACHINE_SECRETS must list at least one name:secret entry.'] };
  }
  const parsed = entries.map(parseMachineEntry);
  const malformed = parsed.flatMap((m, i) => (m === undefined ? [i + 1] : []));
  if (malformed.length > 0) {
    const positions = malformed.map((n) => `entry ${n}`).join(', ');
    return { machines: [], problems: [`MACHINE_SECRETS ${positions} must look like name:secret.`] };
  }
  const machines = parsed as Machine[];
  return { machines, problems: checkMachines(machines) };
}

function isLocalhost(url: string): boolean {
  const { hostname } = new URL(url);
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

function parseUrl(name: string, value: string): URL {
  try {
    return new URL(value);
  } catch {
    throw new ConfigError(`${name} must be a valid URL.`);
  }
}

function parseAuthMode(value: string | undefined): Config['authMode'] {
  const mode = value?.trim() || 'google';
  if (mode !== 'google' && mode !== 'mock') {
    throw new ConfigError('AUTH_MODE must be "google" or "mock".');
  }
  return mode;
}

function checkOrigins(env: Env, authMode: Config['authMode']): string[] {
  const problems: string[] = [];
  const base = parseUrl('BASE_URL', env.BASE_URL!);
  const content = parseUrl('CONTENT_URL', env.CONTENT_URL!);
  if (base.origin === content.origin) {
    problems.push('BASE_URL and CONTENT_URL must differ in origin.');
  }
  if (authMode === 'mock' && !isLocalhost(env.BASE_URL!)) {
    problems.push('AUTH_MODE mock works only when BASE_URL is localhost or 127.0.0.1.');
  }
  return problems;
}

function checkGoogle(env: Env, authMode: Config['authMode']): string[] {
  if (authMode !== 'google') return [];
  return ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']
    .filter((name) => !env[name])
    .map((name) => `${name} is required when AUTH_MODE is google.`);
}

function trimValues(env: Env): Env {
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v?.trim()]));
}

export function loadConfig(rawEnv: Env): Config {
  const env = trimValues(rawEnv);
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new ConfigError(`Missing required settings: ${missing.join(', ')}.`);
  }
  const authMode = parseAuthMode(env.AUTH_MODE);
  const { machines, problems: machineProblems } = parseMachines(env.MACHINE_SECRETS);
  const problems = [...checkOrigins(env, authMode), ...checkGoogle(env, authMode), ...machineProblems];
  if (env.SESSION_SECRET!.length < MIN_SECRET_LENGTH) {
    problems.push(`SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters.`);
  }
  if (problems.length > 0) {
    throw new ConfigError(problems.join(' '));
  }
  const cdn = splitList(env.CDN_ALLOWLIST);
  return {
    baseUrl: env.BASE_URL!,
    contentUrl: env.CONTENT_URL!,
    authMode,
    googleClientId: env.GOOGLE_CLIENT_ID,
    googleClientSecret: env.GOOGLE_CLIENT_SECRET,
    allowedEmails: splitList(env.ALLOWED_EMAILS).map((e) => e.toLowerCase()),
    allowedAccounts: splitList(env.ALLOWED_ACCOUNTS).map((e) => e.toLowerCase()),
    sessionSecret: env.SESSION_SECRET!,
    machines,
    cdnAllowlist: cdn.length > 0 ? cdn : DEFAULT_CDN_ALLOWLIST,
  };
}
