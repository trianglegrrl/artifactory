import { ValidationError } from './errors';

export { contentTypeFor } from './content-type';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const ID_LENGTH = 12;
const UNBIASED_LIMIT = 252; // the largest multiple of 36 that fits in a byte

/** 12 random characters from a-z0-9. */
export function newId(): string {
  let id = '';
  while (id.length < ID_LENGTH) {
    for (const b of crypto.getRandomValues(new Uint8Array(ID_LENGTH))) {
      if (b < UNBIASED_LIMIT && id.length < ID_LENGTH) id += ALPHABET[b % ALPHABET.length];
    }
  }
  return id;
}

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function checkProjectSlug(s: string): void {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(s)) {
    throw new ValidationError(
      `Invalid project slug "${s}". Use 1 to 63 lowercase letters, digits, or dashes, starting with a letter or digit.`,
    );
  }
}

export function checkDatabaseName(s: string): void {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(s)) {
    throw new ValidationError(
      `Invalid database name "${s}". Use 1 to 63 lowercase letters, digits, or underscores, starting with a letter.`,
    );
  }
}

const MAX_PATH_LENGTH = 512;

export function checkFilePath(p: string): void {
  const shown = JSON.stringify(p.length > 80 ? `${p.slice(0, 80)}...` : p);
  if (p.length < 1 || p.length > MAX_PATH_LENGTH) {
    throw new ValidationError(`File path ${shown} must be 1 to ${MAX_PATH_LENGTH} characters.`);
  }
  // eslint-disable-next-line no-control-regex
  if (p.includes('\\') || /[\u0000-\u001f]/.test(p)) {
    throw new ValidationError(`File path ${shown} must use "/" separators and no control characters.`);
  }
  if (p.startsWith('/')) throw new ValidationError(`File path ${shown} must be relative.`);
  if (p.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new ValidationError(`File path ${shown} must not contain empty, "." or ".." segments.`);
  }
  if (p.split('/')[0] === 'v') {
    throw new ValidationError(`File path ${shown} must not be "v" or start with "v/"; the version route /a/<id>/v/<n>/ would shadow it.`);
  }
}
