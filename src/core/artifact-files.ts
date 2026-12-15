import { contentTypeFor } from './content-type';
import { ValidationError } from './errors';
import { checkFilePath } from './ids';
import type { FileRow } from './types';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_PUBLISH_BYTES = 50 * 1024 * 1024;

export type FileInput = { path: string; content: Uint8Array | null; contentType?: string };

export type StoredFile = { path: string; contentType: string; size: number; hash: string };

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Checks paths, duplicates, and size limits for the files a publish names. */
export function validateFileInputs(files: readonly FileInput[]): void {
  const seen = new Set<string>();
  let total = 0;
  for (const f of files) {
    checkFilePath(f.path);
    if (seen.has(f.path)) throw new ValidationError(`File path "${f.path}" appears twice in one publish.`);
    seen.add(f.path);
    const size = f.content?.byteLength ?? 0;
    if (size > MAX_FILE_BYTES) {
      throw new ValidationError(`File "${f.path}" is ${size} bytes; the limit is 10 MB per file.`);
    }
    total += size;
  }
  if (total > MAX_PUBLISH_BYTES) {
    throw new ValidationError(`This publish is ${total} bytes; the limit is 50 MB per publish.`);
  }
}

/** Hashes each named file with content, in one pass. */
export async function hashInputs(files: readonly FileInput[]): Promise<Map<string, StoredFile & { bytes: Uint8Array }>> {
  const out = new Map<string, StoredFile & { bytes: Uint8Array }>();
  for (const f of files) {
    if (f.content === null) continue;
    out.set(f.path, {
      path: f.path,
      contentType: f.contentType ?? contentTypeFor(f.path),
      size: f.content.byteLength,
      hash: await sha256Hex(f.content),
      bytes: f.content,
    });
  }
  return out;
}

/** The new file list: previous files, minus null-content paths, with named files replaced or added. */
export function mergeFiles(
  previous: readonly StoredFile[],
  inputs: readonly FileInput[],
  hashed: ReadonlyMap<string, StoredFile>,
): StoredFile[] {
  const removed = new Set(inputs.filter((f) => f.content === null).map((f) => f.path));
  const kept = previous.filter((f) => !removed.has(f.path) && !hashed.has(f.path));
  return [...kept, ...hashed.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function toFileRows(artifactId: string, version: number, files: readonly StoredFile[]): FileRow[] {
  return files.map((f) => ({
    artifactId, version, path: f.path, contentType: f.contentType, size: f.size, hash: f.hash,
  }));
}

export function decodeUtf8(path: string, bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new ValidationError(`File "${path}" is not valid UTF-8 text.`);
  }
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) count++;
  return count;
}

/** Applies each replacement in order; each oldStr must occur exactly once in the text at that step. */
export function applyEdits(path: string, text: string, edits: readonly { oldStr: string; newStr: string }[]): string {
  let out = text;
  edits.forEach((e, i) => {
    if (e.oldStr === '') throw new ValidationError(`Edit ${i + 1} has an empty old_str.`);
    const n = countOccurrences(out, e.oldStr);
    if (n === 0) throw new ValidationError(`Edit ${i + 1}: old_str not found in "${path}".`);
    if (n > 1) {
      throw new ValidationError(`Edit ${i + 1}: old_str occurs ${n} times in "${path}"; add context so it matches once.`);
    }
    out = out.replace(e.oldStr, () => e.newStr);
  });
  return out;
}
