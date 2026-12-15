import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { ValidationError } from '../../src/core/errors';
import { openNodeEngine } from '../../src/node/engine';
import { describeDatabaseEngine } from '../contract/database-engine';

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'engine-'));
  dirs.push(dir);
  return dir;
};

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describeDatabaseEngine('node', async () => openNodeEngine(tempDir()));

describe('node engine id validation', () => {
  const bad = ['../x', 'A1', 'a-b', '', 'a.b', 'a/b'];

  test.each(bad)('rejects %j before touching the disk', async (id) => {
    const dir = tempDir();
    const e = openNodeEngine(dir);
    await expect(e.create(id)).rejects.toBeInstanceOf(ValidationError);
    await expect(e.drop(id)).rejects.toBeInstanceOf(ValidationError);
    await expect(e.exec(id, [{ sql: 'SELECT 1' }])).rejects.toBeInstanceOf(ValidationError);
    await expect(e.schema(id)).rejects.toBeInstanceOf(ValidationError);
    expect(existsSync(join(dir, '..', 'x.sqlite'))).toBe(false);
  });
});
