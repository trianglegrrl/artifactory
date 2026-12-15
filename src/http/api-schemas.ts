import { z } from 'zod';
import { LIST_LIMITS } from '../core/artifact-list';
import { TEXT_LIMITS } from '../core/artifacts';
import { ValidationError } from '../core/errors';
import type { EditInput, FileInput, ListInput, PublishInput } from '../core/service';

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function decodeBase64(path: string, text: string): Uint8Array {
  if (text.length % 4 !== 0 || !BASE64.test(text)) {
    throw new ValidationError(`File "${path}" is not valid base64.`);
  }
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

const fileSchema = z.strictObject({
  path: z.string().describe('File path inside the artifact, such as "index.html".'),
  content: z.string().nullable().describe('File content; null removes the file from the new version.'),
  encoding: z.enum(['utf8', 'base64']).default('utf8').describe('How content is encoded: utf8 (default) or base64 for binary files.'),
});

const forceField = z.boolean().optional().describe('Overwrite even when base_version is stale. Prefer reading and merging.');
const labelField = z.string().max(TEXT_LIMITS.label).optional().describe('Short note naming this version, up to 100 characters.');

const metaFields = {
  project: z.string().describe('Project slug the artifact belongs to.'),
  artifact_id: z.string().optional().describe('Artifact to update; leave out to create a new artifact.'),
  create_project: z.boolean().optional().describe('Create the project if it does not exist.'),
  title: z.string().max(TEXT_LIMITS.title).optional().describe('Artifact title shown in the gallery, up to 200 characters.'),
  description: z.string().max(TEXT_LIMITS.description).optional()
    .describe('One-sentence summary of the artifact, up to 2,000 characters.'),
  label: labelField,
  base_version: z.number().int().optional().describe('Version you last read; required with artifact_id.'),
  force: forceField,
};

export const publishSchema = z.strictObject({
  ...metaFields,
  files: z.array(fileSchema).describe('Files to add, replace, or remove; files not listed carry over from the base version.'),
});
export const uploadMetaSchema = z.strictObject(metaFields);
export const editSchema = z.strictObject({
  path: z.string().describe('Path of the file to edit.'),
  edits: z.array(z.strictObject({
    old_str: z.string().describe('Exact text to replace; must occur once in the file.'),
    new_str: z.string().describe('Replacement text.'),
  })).describe('Replacements applied in order.'),
  base_version: z.number().int().describe('Version you last read.'),
  force: forceField,
  label: labelField,
});

/** Timestamps are compared as text, which works only while the UTC year has four digits. */
function hasFourDigitYear(text: string): boolean {
  const year = new Date(text).getUTCFullYear();
  return year >= 0 && year <= 9999;
}

const dateField = z.union([z.iso.date(), z.iso.datetime({ offset: true })], 'must be a date such as 2026-12-15 or an ISO 8601 time')
  .refine(hasFourDigitYear, 'must fall in the years 0000 to 9999 in UTC');
const limitField = z.number().int().min(1).max(LIST_LIMITS.maxPage);

export const listFields = {
  project: z.string().min(1).max(LIST_LIMITS.project).optional().describe('Project slug; leave out to list every project.'),
  q: z.string().max(LIST_LIMITS.query).optional()
    .describe(`Words to search for, up to ${LIST_LIMITS.words}; each must appear in the title or description, in any letter case.`),
  author: z.string().min(1).max(LIST_LIMITS.author).optional().describe('Account that published the current version, such as you@example.com.'),
  updated_since: dateField.optional()
    .describe('Only artifacts updated at or after this date or time, such as 2026-12-15 (midnight UTC) or 2026-12-15T09:00:00Z.'),
  updated_before: dateField.optional().describe('Only artifacts updated before this date or time, in the same formats.'),
  limit: limitField.optional().describe(`Artifacts per page, 1 to ${LIST_LIMITS.maxPage}; default ${LIST_LIMITS.defaultPage}.`),
  cursor: z.string().min(1).max(LIST_LIMITS.cursor).optional().describe('nextCursor from the previous page; keep the other filters the same.'),
};

/** The list filters as a query string carries them, where every value is text. */
export const listQuerySchema = z.strictObject({
  ...listFields,
  limit: z.string().regex(/^\d+$/, 'must be a whole number').transform(Number).pipe(limitField).optional(),
});

export const createDbSchema = z.strictObject({ name: z.string().describe('Database name, unique within the project.') });
export const querySchema = z.strictObject({
  statements: z.array(z.strictObject({
    sql: z.string().describe('One SQL statement.'),
    params: z.array(z.unknown()).optional().describe('Values for the positional ? placeholders, in order.'),
  })).describe('Statements to run in order, in one transaction.'),
});

type Meta = z.infer<typeof uploadMetaSchema>;

export function toPublishInput(meta: Meta, files: FileInput[]): PublishInput {
  return {
    project: meta.project, files,
    ...(meta.artifact_id !== undefined && { artifactId: meta.artifact_id }),
    ...(meta.create_project !== undefined && { createProject: meta.create_project }),
    ...(meta.title !== undefined && { title: meta.title }),
    ...(meta.description !== undefined && { description: meta.description }),
    ...(meta.label !== undefined && { label: meta.label }),
    ...(meta.base_version !== undefined && { baseVersion: meta.base_version }),
    ...(meta.force !== undefined && { force: meta.force }),
  };
}

export function toListInput(fields: z.infer<typeof listQuerySchema>): ListInput {
  const iso = (text: string) => new Date(text).toISOString();
  return {
    ...(fields.project !== undefined && { project: fields.project }),
    ...(fields.q !== undefined && { query: fields.q }),
    ...(fields.author !== undefined && { author: fields.author }),
    ...(fields.updated_since !== undefined && { updatedSince: iso(fields.updated_since) }),
    ...(fields.updated_before !== undefined && { updatedBefore: iso(fields.updated_before) }),
    ...(fields.limit !== undefined && { limit: fields.limit }),
    ...(fields.cursor !== undefined && { cursor: fields.cursor }),
  };
}

export function decodeFiles(files: z.infer<typeof fileSchema>[]): FileInput[] {
  const encoder = new TextEncoder();
  return files.map((f) => ({
    path: f.path,
    content: f.content === null ? null : f.encoding === 'base64' ? decodeBase64(f.path, f.content) : encoder.encode(f.content),
  }));
}

export function toEditInput(artifactId: string, body: z.infer<typeof editSchema>): EditInput {
  return {
    artifactId, path: body.path, baseVersion: body.base_version,
    edits: body.edits.map((e) => ({ oldStr: e.old_str, newStr: e.new_str })),
    ...(body.force !== undefined && { force: body.force }),
    ...(body.label !== undefined && { label: body.label }),
  };
}
