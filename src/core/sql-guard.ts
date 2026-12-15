import { ValidationError } from './errors';
import type { Statement } from './types';

export const MAX_PARAMS = 100;
export const MAX_SQL_BYTES = 100_000;
export const MAX_ROWS = 1000;

/** The only statement kinds allowed; everything else (transaction control, ATTACH, VACUUM, ...) is refused. */
const ALLOWED_FIRST_WORDS = [
  'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'WITH', 'VALUES', 'CREATE', 'DROP', 'ALTER',
] as const;
const ALLOWED_FIRST_WORD_SET: ReadonlySet<string> = new Set(ALLOWED_FIRST_WORDS);

// Outside quotes and comments only ASCII is allowed, so the scan below never has to match SQLite's handling
// of a byte order mark, other whitespace, or non-ASCII identifier characters.
const WORD_START = /[A-Za-z0-9_]/;
const WORD_CHAR = /[A-Za-z0-9_$]/;
const ALLOWED_OUTSIDE_QUOTES = /[\x20-\x7E\t\n\r]/;
const CHARACTER_MESSAGE =
  'Outside quotes and comments, SQL may contain only printable ASCII, tabs, and line breaks.';
/** Characters that begin a named or TCL-style SQLite variable, such as `$a(--)`, which hides SQL from this scan. */
const VARIABLE_START = /[$@#:]/;
const VARIABLE_MESSAGE = 'Named variables ($a, :a, @a, #a) are not supported; use positional ? or ?NNN parameters.';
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

/** Upper-cases ASCII letters only, so that no non-ASCII letter folds into a keyword. */
const asciiUpper = (word: string): string => word.replace(/[a-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 32));

function skipComment(sql: string, start: number): number {
  if (sql[start + 1] === '-') {
    const nl = sql.indexOf('\n', start);
    return nl === -1 ? sql.length : nl + 1;
  }
  const end = sql.indexOf('*/', start + 2);
  if (end === -1) throw new ValidationError('SQL has an unterminated comment.');
  return end + 2;
}

const scanWhile = (sql: string, from: number, pattern: RegExp): number => {
  let j = from;
  while (j < sql.length && pattern.test(sql[j])) j += 1;
  return j;
};

/** Reads the token at `i`; returns it (null for whitespace and comments) and the index just past it. */
function scanToken(sql: string, i: number): { token: Token | null; next: number } {
  const ch = sql[i];
  if (ch in QUOTES) return { token: { kind: 'other' }, next: skipQuoted(sql, i) };
  if ((ch === '-' && sql[i + 1] === '-') || (ch === '/' && sql[i + 1] === '*')) {
    return { token: null, next: skipComment(sql, i) };
  }
  if (ch === ';') return { token: { kind: 'semi' }, next: i + 1 };
  // A positional parameter is `?` plus any ASCII digits; scanning resumes right after them.
  if (ch === '?') return { token: { kind: 'other' }, next: scanWhile(sql, i + 1, /[0-9]/) };
  if (VARIABLE_START.test(ch)) throw new ValidationError(VARIABLE_MESSAGE);
  if (WORD_START.test(ch)) {
    const next = scanWhile(sql, i, WORD_CHAR);
    return { token: { kind: 'word', text: asciiUpper(sql.slice(i, next)) }, next };
  }
  if (!ALLOWED_OUTSIDE_QUOTES.test(ch)) throw new ValidationError(CHARACTER_MESSAGE);
  return { token: /[ \t\n\r]/.test(ch) ? null : { kind: 'other' }, next: i + 1 };
}

/** Splits SQL into words, semicolons, and other tokens, dropping comments, whitespace, and string contents. */
function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < sql.length;) {
    const { token, next } = scanToken(sql, i);
    if (token) tokens.push(token);
    i = next;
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
  if (first === undefined || !ALLOWED_FIRST_WORD_SET.has(first)) {
    throw new ValidationError(`A statement must start with one of: ${ALLOWED_FIRST_WORDS.join(', ')}.`);
  }
  const bodyEnd = isTriggerStart(tokens) ? triggerEnd(tokens) : tokens.findIndex((t) => t.kind === 'semi');
  if (bodyEnd === -1) return;
  const rest = tokens.slice(bodyEnd);
  const afterOptionalSemi = rest[0]?.kind === 'semi' ? rest.slice(1) : rest;
  if (afterOptionalSemi.length > 0) {
    throw new ValidationError('Send one SQL statement per entry; stacked statements are not allowed.');
  }
}

const PRAGMA_MESSAGE =
  'PRAGMA is unavailable, including pragma_* functions, and the word "pragma" may not appear anywhere in ' +
  'the SQL text, comments included. Use the schema call for introspection, and pass text that contains ' +
  '"pragma" as a bound parameter.';

function checkShape(statement: Statement): void {
  const s = statement as { sql?: unknown; params?: unknown } | null;
  if (typeof s?.sql !== 'string') throw new ValidationError('Each statement needs an sql string.');
  if (s.params !== undefined && !Array.isArray(s.params)) throw new ValidationError('params must be an array.');
}

function checkStatement(statement: Statement): void {
  checkShape(statement);
  const bytes = new TextEncoder().encode(statement.sql).length;
  if (bytes > MAX_SQL_BYTES) throw new ValidationError(`A statement may be at most ${MAX_SQL_BYTES} bytes.`);
  if ((statement.params?.length ?? 0) > MAX_PARAMS) {
    throw new ValidationError(`A statement may bind at most ${MAX_PARAMS} parameters.`);
  }
  if (statement.sql.includes('\0')) throw new ValidationError('SQL must not contain a NUL character.');
  if (/pragma/i.test(statement.sql)) throw new ValidationError(PRAGMA_MESSAGE);
  const tokens = tokenize(statement.sql);
  if (tokens.length === 0 || tokens.every((t) => t.kind === 'semi')) {
    throw new ValidationError('A statement must not be empty.');
  }
  checkSingleStatement(tokens);
}

/** The statement's first word, ASCII-uppercased; comments and whitespace cannot hide it. Assumes the statement passed checkStatements. */
export function firstWord(sql: string): string {
  return wordAt(tokenize(sql), 0) ?? '';
}

/** Throws ValidationError unless every statement is one plain statement that stays inside its transaction and database. */
export function checkStatements(statements: Statement[]): void {
  if (statements.length === 0) throw new ValidationError('Send at least one statement.');
  statements.forEach(checkStatement);
}
