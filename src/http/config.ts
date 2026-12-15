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

function checkMachines(machines: Machine[]): string[] {
  const problems: string[] = [];
  const names = new Set<string>();
  const secrets = new Set<string>();
  for (const { name, secret } of machines) {
    if (secret.length < MIN_SECRET_LENGTH) {
      problems.push(`MACHINE_SECRETS secret for machine ${name} must be at least ${MIN_SECRET_LENGTH} characters.`);
    }
    if (names.has(name)) problems.push(`MACHINE_SECRETS lists the machine name ${name} more than once.`);
    if (secrets.has(secret)) problems.push(`MACHINE_SECRETS gives machine ${name} a secret that another machine already uses.`);
    names.add(name);
    secrets.add(secret);
  }
  return problems;
}

function parseMachines(value: string | undefined): { machines: Machine[]; problems: string[] } {
  const entries = splitList(value);
  if (entries.length === 0) {
    return { machines: [], problems: ['MACHINE_SECRETS must list at least one name:secret entry.'] };
  }
  const parsed = entries.map(parseMachineEntry);
  if (parsed.some((m) => m === undefined)) {
    return { machines: [], problems: ['MACHINE_SECRETS entries must look like name:secret.'] };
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
    throw new Error(`${name} must be a valid URL.`);
  }
}

function parseAuthMode(value: string | undefined): Config['authMode'] {
  const mode = value?.trim() || 'google';
  if (mode !== 'google' && mode !== 'mock') {
    throw new Error('AUTH_MODE must be "google" or "mock".');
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
    throw new Error(`Missing required settings: ${missing.join(', ')}.`);
  }
  const authMode = parseAuthMode(env.AUTH_MODE);
  const { machines, problems: machineProblems } = parseMachines(env.MACHINE_SECRETS);
  const problems = [...checkOrigins(env, authMode), ...checkGoogle(env, authMode), ...machineProblems];
  if (env.SESSION_SECRET!.length < MIN_SECRET_LENGTH) {
    problems.push(`SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters.`);
  }
  if (problems.length > 0) {
    throw new Error(problems.join(' '));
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
