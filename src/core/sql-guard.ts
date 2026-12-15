import { ValidationError } from './errors';
import type { Statement } from './types';

export const MAX_PARAMS = 100;
export const MAX_SQL_BYTES = 100_000;
export const MAX_ROWS = 1000;

/** Keywords that would let a statement leave its transaction or reach another database or file. */
const FORBIDDEN_FIRST_WORDS = new Set([
  'BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'ATTACH', 'DETACH', 'PRAGMA', 'VACUUM',
]);

const WORD_CHAR = /[A-Za-z0-9_$]/;
const QUOTES: Record<string, string> = { "'": "'", '"': '"', '`': '`', '[': ']' };

type Token = { kind: 'word'; text: string } | { kind: 'semi' } | { kind: 'other' };

function skipQuoted(sql: string, start: number): number {
  const close = QUOTES[sql[start]];
  // Brackets do not escape; the other quotes escape by doubling.
  const doubles = close !== ']';
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === close) {
      if (doubles && sql[i + 1] === close) i += 2;
      else return i + 1;
    } else i += 1;
  }
  throw new ValidationError('SQL has an unterminated quoted string or identifier.');
}

function skipComment(sql: string, start: number): number {
  if (sql[start + 1] === '-') {
    const nl = sql.indexOf('\n', start);
    return nl === -1 ? sql.length : nl + 1;
  }
  const end = sql.indexOf('*/', start + 2);
  if (end === -1) throw new ValidationError('SQL has an unterminated comment.');
  return end + 2;
}

/** Splits SQL into words, semicolons, and other tokens, dropping comments, whitespace, and string contents. */
function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch in QUOTES) {
      i = skipQuoted(sql, i);
      tokens.push({ kind: 'other' });
    } else if ((ch === '-' && sql[i + 1] === '-') || (ch === '/' && sql[i + 1] === '*')) {
      i = skipComment(sql, i);
    } else if (ch === ';') {
      tokens.push({ kind: 'semi' });
      i += 1;
    } else if (WORD_CHAR.test(ch)) {
      let j = i;
      while (j < sql.length && WORD_CHAR.test(sql[j])) j += 1;
      tokens.push({ kind: 'word', text: sql.slice(i, j).toUpperCase() });
      i = j;
    } else {
      if (!/\s/.test(ch)) tokens.push({ kind: 'other' });
      i += 1;
    }
  }
  return tokens;
}

const wordAt = (tokens: Token[], i: number): string | undefined => {
  const t = tokens[i];
  return t?.kind === 'word' ? t.text : undefined;
};

function isTriggerStart(tokens: Token[]): boolean {
  if (wordAt(tokens, 0) !== 'CREATE') return false;
  const next = wordAt(tokens, 1);
  return next === 'TRIGGER' || ((next === 'TEMP' || next === 'TEMPORARY') && wordAt(tokens, 2) === 'TRIGGER');
}

/** Returns the index just past the trigger's closing END. */
function triggerEnd(tokens: Token[]): number {
  let depth = 0;
  let inBody = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const w = wordAt(tokens, i);
    if (w === 'BEGIN' && !inBody) {
      inBody = true;
      depth = 1;
    } else if (inBody && w === 'CASE') depth += 1;
    else if (inBody && w === 'END') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  throw new ValidationError('CREATE TRIGGER has no closing END.');
}

function checkSingleStatement(tokens: Token[]): void {
  const first = wordAt(tokens, 0);
  if (first && FORBIDDEN_FIRST_WORDS.has(first)) {
    throw new ValidationError(`${first} statements are not allowed.`);
  }
  const bodyEnd = isTriggerStart(tokens) ? triggerEnd(tokens) : tokens.findIndex((t) => t.kind === 'semi');
  if (bodyEnd === -1) return;
  const rest = tokens.slice(bodyEnd);
  const afterOptionalSemi = rest[0]?.kind === 'semi' ? rest.slice(1) : rest;
  if (afterOptionalSemi.length > 0) {
    throw new ValidationError('Send one SQL statement per entry; stacked statements are not allowed.');
  }
}

function checkStatement(statement: Statement): void {
  const bytes = new TextEncoder().encode(statement.sql).length;
  if (bytes > MAX_SQL_BYTES) throw new ValidationError(`A statement may be at most ${MAX_SQL_BYTES} bytes.`);
  if ((statement.params?.length ?? 0) > MAX_PARAMS) {
    throw new ValidationError(`A statement may bind at most ${MAX_PARAMS} parameters.`);
  }
  const tokens = tokenize(statement.sql);
  if (tokens.length === 0 || tokens.every((t) => t.kind === 'semi')) {
    throw new ValidationError('A statement must not be empty.');
  }
  checkSingleStatement(tokens);
}

/** Throws ValidationError unless every statement is one plain statement that stays inside its transaction and database. */
export function checkStatements(statements: Statement[]): void {
  if (statements.length === 0) throw new ValidationError('Send at least one statement.');
  statements.forEach(checkStatement);
}
