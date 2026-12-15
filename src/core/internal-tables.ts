/** Marks a Durable Object database as created. Both engines reserve the name so a user table cannot take it. */
export const META_TABLE = '__artifactory_meta';

/** Exact names of tables the runtimes create for themselves. */
const INTERNAL_TABLES: ReadonlySet<string> = new Set([META_TABLE, '__cf_kv', '__miniflare_do_name']);

/** Prefixes SQLite and Cloudflare reserve. */
const RESERVED_PREFIX = /^(sqlite_|_cf_)/;

/** True for a table `schema` leaves out: one SQLite or the runtime made, never a user table with a similar name. */
export function isHiddenTable(name: string): boolean {
  return INTERNAL_TABLES.has(name) || RESERVED_PREFIX.test(name);
}
