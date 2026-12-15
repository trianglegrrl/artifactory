import { describe, expect, test } from 'vitest';
import { isHiddenTable, META_TABLE } from '../../src/core/internal-tables';

describe('isHiddenTable', () => {
  test.each(['sqlite_sequence', 'sqlite_stat1', '_cf_KV', '_cf_METADATA', META_TABLE, '__cf_kv', '__miniflare_do_name'])(
    'hides %s', (name) => {
      expect(isHiddenTable(name)).toBe(true);
    });
  test.each(['t', '__cf_users', '__miniflare_notes', 'my_cf_table', 'cf_', 'sqlite'])('shows %s', (name) => {
    expect(isHiddenTable(name)).toBe(false);
  });
});
