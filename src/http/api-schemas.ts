import { z } from 'zod';
import { TEXT_LIMITS } from '../core/artifacts';
import { ValidationError } from '../core/errors';
import type { EditInput, FileInput, PublishInput } from '../core/service';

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
