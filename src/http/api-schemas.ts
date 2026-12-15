import { z } from 'zod';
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
  path: z.string(),
  content: z.string().nullable(),
  encoding: z.enum(['utf8', 'base64']).default('utf8'),
});

const metaFields = {
  project: z.string(),
  artifact_id: z.string().optional(),
  create_project: z.boolean().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  label: z.string().optional(),
  base_version: z.number().int().optional(),
  force: z.boolean().optional(),
};

export const publishSchema = z.strictObject({ ...metaFields, files: z.array(fileSchema) });
export const uploadMetaSchema = z.strictObject(metaFields);
export const editSchema = z.strictObject({
  path: z.string(),
  edits: z.array(z.strictObject({ old_str: z.string(), new_str: z.string() })),
  base_version: z.number().int(),
  force: z.boolean().optional(),
  label: z.string().optional(),
});
export const createDbSchema = z.strictObject({ name: z.string() });
export const querySchema = z.strictObject({
  statements: z.array(z.strictObject({ sql: z.string(), params: z.array(z.unknown()).optional() })),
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
