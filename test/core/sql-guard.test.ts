import { describe, expect, test } from 'vitest';
import { ValidationError } from '../../src/core/errors';
import { checkStatements, firstWord } from '../../src/core/sql-guard';

const bad = (sql: string, params?: unknown[]) =>
  expect(() => checkStatements([{ sql, params }])).toThrow(ValidationError);
const ok = (sql: string) => expect(() => checkStatements([{ sql }])).not.toThrow();

describe('checkStatements', () => {
  test('rejects transaction control and PRAGMA', () => {
    for (const k of ['BEGIN', 'begin immediate', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT s', 'RELEASE s',
      'ATTACH DATABASE x AS y', 'DETACH y', 'PRAGMA user_version', 'VACUUM INTO \'x\'']) bad(k);
  });
  test('rejects RELEASE, VACUUM, and END', () => {
    bad('RELEASE sp'); bad('release savepoint sp'); bad('VACUUM'); bad('vacuum main INTO \'/tmp/x\''); bad('END'); bad('end transaction');
  });
  test('rejects EXPLAIN and any text containing pragma', () => {
    for (const q of ['EXPLAIN PRAGMA user_version', 'explain query plan pragma x', 'EXPLAIN /*c*/ PRAGMA x',
      'EXPLAIN SELECT 1', 'SELECT file FROM pragma_database_list', 'SELECT * FROM "pragma_table_info"(\'t\')',
      "SELECT 'pragma'", 'SELECT [PrAgMa_index_list]']) bad(q);
  });
  test('names the alternatives in the pragma error', () => {
    expect(() => checkStatements([{ sql: "SELECT 'pragma'" }])).toThrow(/schema.*bound parameter/s);
  });
  test('rejects pragma anywhere in the text, comments included, but not in bound parameters', () => {
    bad('SELECT 1 -- pragma'); bad('SELECT 1 /* PRAGMA */');
    expect(() => checkStatements([{ sql: 'SELECT ?', params: ['pragma'] }])).not.toThrow();
  });
  test('rejects malformed statement shapes', () => {
    for (const s of [{ sql: 5 }, { sql: undefined }, { sql: 'SELECT 1', params: 'x' }, { sql: 'SELECT 1', params: {} }, null]) {
      expect(() => checkStatements([s as never])).toThrow(ValidationError);
    }
  });
  test('sees through leading comments and whitespace', () => {
    bad('/* x */ PRAGMA user_version');
    bad('-- x\nATTACH DATABASE x AS y');
    bad('  \n\tBEGIN');
  });
  test('rejects stacked statements', () => {
    bad('SELECT 1; DROP TABLE t');
    bad('SELECT 1;;');
    bad('SELECT 1; /* c */ SELECT 2');
  });
  test('accepts semicolons in strings, comments, and at the end', () => {
    ok("SELECT ';'"); ok('SELECT 1;'); ok('SELECT 1 -- ; x'); ok('SELECT "a;b" FROM t');
    ok('SELECT `a;b` FROM t'); ok('SELECT [a;b] FROM t'); ok('SELECT 1; -- done');
    ok('SELECT 1 /* ; */');
  });
  test('handles doubled quotes as escapes', () => {
    ok("SELECT 'it''s; fine'");
    bad("SELECT 'it''s'; DROP TABLE t");
  });
  test('rejects unterminated strings and comments', () => {
    bad("SELECT 'abc"); bad('SELECT "abc'); bad('SELECT 1 /* open'); bad('SELECT [abc');
  });
  test('accepts a trigger body', () => {
    ok('CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE t SET n = 1; END');
    ok('create temp trigger tr AFTER INSERT ON t BEGIN UPDATE t SET n = CASE WHEN 1 THEN 2 END; DELETE FROM u; END;');
  });
  test('rejects statements stacked after a trigger', () => {
    bad('CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END; DROP TABLE t');
    bad('CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END; PRAGMA user_version');
  });
  test('enforces limits', () => {
    bad('SELECT 1', Array(101).fill(0));
    bad('SELECT ' + 'x'.repeat(100_001));
    bad('');
    bad('  -- only a comment');
  });
  test('counts UTF-8 bytes, not characters', () => {
    bad('SELECT \'' + '€'.repeat(34_000) + "'");
    ok('SELECT \'' + 'x'.repeat(90_000) + "'");
  });
  test('rejects named and TCL-style variables', () => {
    for (const q of ['SELECT $a', 'SELECT :name', 'SELECT @x', 'SELECT #1', 'SELECT $a(--)',
      "SELECT $a(--);PRAGMA temp_store_directory='/tmp'", "SELECT $a(/*);ATTACH DATABASE 'x' AS y;--*/",
      'SELECT 1 FROM t WHERE a = :a(x)', 'SELECT @a(;)']) bad(q);
  });
  test('rejects a variable directly after a positional parameter', () => {
    for (const q of [
      "SELECT ?1$a(--);PRAGMA temp_store_directory='/tmp'",
      "SELECT ?1$a(/*);ATTACH DATABASE 'x' AS y;--*/",
      'SELECT ?$a(--)',
      'SELECT ?12@a', 'SELECT ?1:a', 'SELECT ?1#a',
      "CREATE VIRTUAL TABLE v USING fts5(?1$a(--));PRAGMA temp_store_directory='/tmp'",
      "CREATE VIRTUAL TABLE v USING fts5(?1$a(/*));ATTACH DATABASE 'x' AS y;--*/)",
    ]) bad(q);
  });
  test('rejects a variable directly after a number', () => {
    bad('SELECT 1:a'); bad('SELECT 1@a'); bad('SELECT 1.5:a');
  });
  test('accepts positional parameters in expressions', () => {
    ok('SELECT ?'); ok('SELECT ?1'); ok('SELECT ?1, ?2'); ok('SELECT ?+1'); ok('SELECT ?12*?3');
  });
  test('rejects non-ASCII and control characters outside quotes and comments', () => {
    for (const q of ['SELECT é$a FROM t', 'SELECT xé$a FROM t', '\uFEFFSELECT 1', 'SELECT caſe FROM t',
      'SELECT\f1', 'SELECT\v1', 'SELECT 1\u00A0', 'SELECT\u20281']) bad(q);
  });
  test('names the allowed characters in the character error', () => {
    expect(() => checkStatements([{ sql: '\uFEFFSELECT 1' }])).toThrow(/ASCII/);
  });
  test('accepts non-ASCII text inside quotes and comments', () => {
    ok("SELECT '\uFEFFé'"); ok('SELECT "naïve" FROM t'); ok('SELECT `ü`, [ß] FROM t'); ok('SELECT 1 -- café');
    ok('SELECT 1 /* ž */'); ok('SELECT\t1\r\n');
  });
  test('rejects a NUL character anywhere', () => {
    bad('SELECT 1\0'); bad("SELECT 'a\0b'"); bad('SELECT 1 -- \0'); bad('SELECT "\0"');
  });
  test('rejects the payloads that hid behind a byte order mark or a non-ASCII case fold', () => {
    for (const q of ['\uFEFFCOMMIT', "\uFEFFATTACH DATABASE '/tmp/victim.sqlite' AS v",
      'CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; \uFEFFEND; CREATE TABLE stacked (n); SELECT 1 AS end',
      'CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT caſe; END; CREATE TABLE stacked (n); SELECT 1 AS end']) bad(q);
  });
  test('allows only an allowlisted first word', () => {
    for (const q of ['EXPLAIN SELECT 1', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT s', 'RELEASE s', 'END',
      "ATTACH DATABASE 'x' AS y", 'DETACH y', 'VACUUM', 'ANALYZE', 'REINDEX', 'PRAGMA user_version',
      '(SELECT 1)', 'x SELECT 1']) bad(q);
    expect(() => checkStatements([{ sql: 'ANALYZE' }])).toThrow(/SELECT, INSERT, UPDATE, DELETE, REPLACE, WITH, VALUES, CREATE, DROP, ALTER/);
  });
  test('accepts each allowlisted first word in a realistic statement', () => {
    for (const q of [
      'SELECT 1', 'select * from t where n = ?', 'INSERT INTO t (n) VALUES (1)', 'UPDATE t SET n = 2 WHERE n = 1',
      'DELETE FROM t WHERE n = 1', 'REPLACE INTO t VALUES (1)', 'WITH x AS (SELECT 1) SELECT * FROM x', 'VALUES (1)',
      'CREATE TABLE t (n INTEGER)', 'CREATE INDEX t_n ON t (n)', 'CREATE VIEW v AS SELECT n FROM t',
      'CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE t SET n = CASE WHEN n > 1 THEN 1 END; END',
      'DROP TABLE t', 'ALTER TABLE t ADD COLUMN c', '/* lead */ -- line\n  SELECT 1',
    ]) ok(q);
  });
  test('names positional parameters in the variable error', () => {
    expect(() => checkStatements([{ sql: 'SELECT :name' }])).toThrow(/\?/);
  });
  test('accepts positional parameters and variable characters inside strings and identifiers', () => {
    ok("SELECT ':a', '$b'"); ok('SELECT ?'); ok('SELECT ?1'); ok("SELECT a->>'$.x' FROM t");
    ok('SELECT "@x", [#y], `:z` FROM t'); ok('SELECT a$b FROM t'); ok('SELECT 1 -- $a(');
  });
  test('rejects an empty list', () => { expect(() => checkStatements([])).toThrow(ValidationError); });
});

describe('firstWord', () => {
  test('returns the ASCII-uppercased first word past comments and whitespace', () => {
    expect(firstWord('drop table t')).toBe('DROP');
    expect(firstWord('/* c */ DROP TABLE t')).toBe('DROP');
    expect(firstWord('-- note\n  alter table t add column c')).toBe('ALTER');
    expect(firstWord('SELECT 1')).toBe('SELECT');
  });
});
