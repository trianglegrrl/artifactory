import { index, integer, primaryKey, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';

export const projects = sqliteTable('projects', {
  slug: text('slug').primaryKey(),
  name: text('name').notNull(),
  createdAt: text('created_at').notNull(),
});

export const artifacts = sqliteTable('artifacts', {
  id: text('id').primaryKey(),
  project: text('project').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  currentVersion: integer('current_version').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (t) => [index('artifacts_project_idx').on(t.project)]);

export const versions = sqliteTable('versions', {
  artifactId: text('artifact_id').notNull(),
  number: integer('number').notNull(),
  label: text('label'),
  account: text('account').notNull(),
  machine: text('machine').notNull(),
  hostname: text('hostname'),
  directory: text('directory'),
  createdAt: text('created_at').notNull(),
}, (t) => [primaryKey({ columns: [t.artifactId, t.number] })]);

export const files = sqliteTable('files', {
  artifactId: text('artifact_id').notNull(),
  version: integer('version').notNull(),
  path: text('path').notNull(),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  hash: text('hash').notNull(),
}, (t) => [
  primaryKey({ columns: [t.artifactId, t.version, t.path] }),
  index('files_hash_idx').on(t.hash),
]);

export const databases = sqliteTable('databases', {
  id: text('id').primaryKey(),
  project: text('project').notNull(),
  name: text('name').notNull(),
  account: text('account').notNull(),
  machine: text('machine').notNull(),
  createdAt: text('created_at').notNull(),
}, (t) => [unique().on(t.project, t.name)]);

export const audit = sqliteTable('audit', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  at: text('at').notNull(),
  machine: text('machine').notNull(),
  account: text('account').notNull(),
  action: text('action').notNull(),
  target: text('target').notNull(),
  detail: text('detail'),
}, (t) => [index('audit_at_idx').on(t.at)]);

export const usedCodes = sqliteTable('used_codes', {
  nonce: text('nonce').primaryKey(),
  expiresAt: text('expires_at').notNull(),
});
