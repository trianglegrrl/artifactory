import { describe, expect, test } from 'vitest';
import { ValidationError } from '../../src/core/errors';
import { checkDatabaseName, checkFilePath, checkProjectSlug, newId, slugify } from '../../src/core/ids';
import { contentTypeFor } from '../../src/core/content-type';

describe('ids', () => {
  test('newId returns 12 characters from a-z0-9 and varies', () => {
    const ids = new Set(Array.from({ length: 50 }, newId));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]{12}$/);
  });

  test('slugify lowercases and collapses other characters to single dashes', () => {
    expect(slugify('My Project_v2!')).toBe('my-project-v2');
    expect(slugify('--a  b--')).toBe('a-b');
  });

  test('checkProjectSlug accepts valid slugs and rejects others', () => {
    expect(() => checkProjectSlug('my-proj1')).not.toThrow();
    for (const bad of ['', '-a', 'A', 'a_b', 'a'.repeat(64)]) {
      expect(() => checkProjectSlug(bad)).toThrow(ValidationError);
    }
  });

  test('checkDatabaseName accepts valid names and rejects others', () => {
    expect(() => checkDatabaseName('notes_2')).not.toThrow();
    for (const bad of ['', '1a', 'a-b', 'A', 'a'.repeat(64)]) {
      expect(() => checkDatabaseName(bad)).toThrow(ValidationError);
    }
  });

  test.each(['v', 'v/index.html', 'v/1/a.js'])('checkFilePath rejects %j, which the version route shadows', (bad) => {
    expect(() => checkFilePath(bad)).toThrow(/version/);
  });
  test('checkFilePath accepts names that only start with v', () => {
    expect(() => checkFilePath('vendor/a.js')).not.toThrow();
    expect(() => checkFilePath('a/v/b.js')).not.toThrow();
    expect(() => checkFilePath('v.html')).not.toThrow();
  });
  test('checkFilePath accepts relative paths', () => {
    expect(() => checkFilePath('index.html')).not.toThrow();
    expect(() => checkFilePath('img/a.png')).not.toThrow();
  });

  test.each(['../x', '/abs', 'a\\b', '', 'a//b', 'a/../b', 'a/./b', 'a/', 'a\0b', 'x'.repeat(513)])(
    'checkFilePath rejects %j', (bad) => {
      expect(() => checkFilePath(bad)).toThrow(ValidationError);
    },
  );

  test('contentTypeFor maps extensions and defaults to octet-stream', () => {
    expect(contentTypeFor('index.html')).toBe('text/html; charset=utf-8');
    expect(contentTypeFor('a/b.PNG')).toBe('image/png');
    expect(contentTypeFor('data.xyz')).toBe('application/octet-stream');
    expect(contentTypeFor('Makefile')).toBe('application/octet-stream');
  });
});
