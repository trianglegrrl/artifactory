import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, test } from 'vitest';

/**
 * Runs SQL straight against a Durable Object's storage, bypassing the SQL guard, to record what
 * workerd's SQLite allows by itself. The engine never relies on these limits; the guard enforces its own.
 */
function rawSql(sql: string, ...bindings: unknown[]): Promise<unknown[][]> {
  const stub = env.SHARED_DB.get(env.SHARED_DB.idFromName('raw-sqlite-probe'));
  return runInDurableObject(stub, (_instance, state) => [...state.storage.sql.exec(sql, ...bindings).raw()]);
}

describe('workerd SQLite without the guard', () => {
  test('refuses ATTACH', async () => {
    await expect(rawSql("ATTACH DATABASE 'x' AS y")).rejects.toThrow(/not authorized/);
  });

  test('refuses VACUUM INTO', async () => {
    await expect(rawSql("VACUUM INTO '/tmp/x'")).rejects.toThrow(/cannot VACUUM/);
  });

  test('refuses load_extension', async () => {
    await expect(rawSql("SELECT load_extension('x')")).rejects.toThrow(/not authorized/);
  });

  test('parses a TCL-style variable as one token, so the guard must reject it', async () => {
    expect(await rawSql('SELECT $a(--)', 'x')).toEqual([['x']]);
  });
});
