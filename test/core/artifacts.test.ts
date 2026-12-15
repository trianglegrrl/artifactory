import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { ConflictError, NotFoundError, ValidationError } from '../../src/core/errors';
import { createService, type FileInput, type Service } from '../../src/core/service';
import type { Actor, BlobStore, MetadataStore } from '../../src/core/types';
import { openNodeBlobs } from '../../src/node/blobs';
import { openNodeEngine } from '../../src/node/engine';
import { openNodeMetadata } from '../../src/node/metadata';

const enc = new TextEncoder();
const dec = new TextDecoder();
const actor: Actor = { account: 'a@x.com', machine: 'laptop', hostname: 'host1', directory: '/work/a' };
const other: Actor = { account: 'b@x.com', machine: 'desktop' };
const MB = 1024 * 1024;

const html = (path: string, text: string): FileInput => ({ path, content: enc.encode(text) });

let dir: string;
let meta: MetadataStore;
let blobs: BlobStore;
let svc: Service;
let counter: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'artifactory-svc-'));
  meta = openNodeMetadata(':memory:', 'migrations');
  blobs = openNodeBlobs(join(dir, 'blobs'));
  counter = 0;
  svc = createService({
    meta,
    blobs,
    engine: openNodeEngine(join(dir, 'dbs')),
    now: () => new Date('2026-01-02T03:04:05.000Z'),
    newId: () => `id${String(++counter).padStart(10, '0')}`,
    contentUrl: 'http://content.test',
  });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function first(files: FileInput[] = [html('index.html', '<h1>a</h1>')]) {
  return svc.publish(actor, { project: 'p', createProject: true, title: 'T', files });
}

async function paths(id: string, version?: number) {
  const view = await svc.read(id, { version });
  return view.files.map((f) => f.path).sort();
}

describe('publish', () => {
  test('first publish creates version 1 and returns the content URL', async () => {
    const a = await first();
    expect(a.currentVersion).toBe(1);
    expect(a.url).toBe(`http://content.test/a/${a.id}/`);
    expect(a.lastAuthor).toEqual({ account: 'a@x.com', machine: 'laptop' });
    expect(a.files).toEqual([{ path: 'index.html', contentType: 'text/html; charset=utf-8', size: 10 }]);
    expect((await meta.getProject('p'))?.name).toBe('p');
  });

  test.each([
    ['title', { title: 't'.repeat(201) }, /title.*200/],
    ['description', { description: 'd'.repeat(2001) }, /description.*2,000/],
    ['label', { label: 'l'.repeat(101) }, /label.*100/],
  ])('rejects a %s over its length limit', async (_field, extra, message) => {
    const input = { project: 'p', createProject: true, title: 'T', files: [html('index.html', 'x')], ...extra };
    await expect(svc.publish(actor, input)).rejects.toThrow(message);
    await expect(svc.publish(actor, input)).rejects.toBeInstanceOf(ValidationError);
  });

  test('an edit rejects a label over 100 characters', async () => {
    const a = await first();
    await expect(svc.edit(actor, {
      artifactId: a.id, path: 'index.html', edits: [{ oldStr: 'a', newStr: 'b' }], baseVersion: 1, label: 'l'.repeat(101),
    })).rejects.toThrow(/label.*100/);
  });

  test('an unknown project fails and lists existing projects', async () => {
    await first();
    await expect(svc.publish(actor, { project: 'zzz', title: 'T', files: [html('index.html', 'x')] }))
      .rejects.toThrow(/zzz.*\bp\b.*create_project/s);
    await expect(svc.publish(actor, { project: 'zzz', title: 'T', files: [html('index.html', 'x')] }))
      .rejects.toBeInstanceOf(ValidationError);
  });

  test('an invalid project slug is rejected', async () => {
    await expect(svc.publish(actor, { project: 'Bad Slug', createProject: true, title: 'T', files: [html('index.html', 'x')] }))
      .rejects.toBeInstanceOf(ValidationError);
  });

  test('a new artifact needs a title and an index.html', async () => {
    await expect(svc.publish(actor, { project: 'p', createProject: true, files: [html('index.html', 'x')] }))
      .rejects.toThrow(/title/);
    await expect(svc.publish(actor, { project: 'p', createProject: true, title: 'T', files: [html('a.html', 'x')] }))
      .rejects.toThrow(/index\.html/);
    expect((await svc.list()).artifacts).toHaveLength(0);
  });

  test('republish carries unnamed files, replaces named ones, and removes null content', async () => {
    const a = await first([html('index.html', 'one'), html('a.css', 'a'), html('b.js', 'b')]);
    const b = await svc.publish(other, {
      artifactId: a.id, project: 'p', baseVersion: 1,
      files: [html('index.html', 'two'), { path: 'b.js', content: null }, html('c.txt', 'c')],
    });
    expect(b.currentVersion).toBe(2);
    expect(await paths(a.id)).toEqual(['a.css', 'c.txt', 'index.html']);
    expect((await svc.read(a.id, { paths: ['index.html'] })).contents).toEqual({ 'index.html': 'two' });
    expect(await paths(a.id, 1)).toEqual(['a.css', 'b.js', 'index.html']);
    expect(b.lastAuthor).toEqual({ account: 'b@x.com', machine: 'desktop' });
  });

  test('title and description keep their previous values when omitted', async () => {
    const a = await svc.publish(actor, {
      project: 'p', createProject: true, title: 'T', description: 'D', files: [html('index.html', 'x')],
    });
    const b = await svc.publish(actor, { artifactId: a.id, project: 'p', baseVersion: 1, files: [html('x.txt', 'y')] });
    expect([b.title, b.description]).toEqual(['T', 'D']);
    const c = await svc.publish(actor, { artifactId: a.id, project: 'p', baseVersion: 2, title: 'New', files: [] });
    expect([c.title, c.description]).toEqual(['New', 'D']);
  });

  test('removing index.html is rejected and an update that keeps it succeeds', async () => {
    const a = await first([html('index.html', 'x'), html('a.txt', 'a')]);
    await expect(svc.publish(actor, {
      artifactId: a.id, project: 'p', baseVersion: 1, files: [{ path: 'index.html', content: null }],
    })).rejects.toThrow(/index\.html/);
    expect(await svc.versions(a.id)).toHaveLength(1);
    const b = await svc.publish(actor, { artifactId: a.id, project: 'p', baseVersion: 1, files: [html('a.txt', 'b')] });
    expect(b.currentVersion).toBe(2);
    expect(await paths(a.id)).toEqual(['a.txt', 'index.html']);
  });

  test('a failed first publish with createProject leaves no project and no audit entry', async () => {
    await expect(svc.publish(actor, { project: 'newp', createProject: true, files: [html('index.html', 'x')] }))
      .rejects.toThrow(/title/);
    await expect(svc.publish(actor, { project: 'newp', createProject: true, title: 'T', files: [html('a.txt', 'x')] }))
      .rejects.toThrow(/index\.html/);
    expect(await meta.getProject('newp')).toBeNull();
    expect(await meta.listAudit(10)).toEqual([]);
  });

  test('an empty title on update is rejected', async () => {
    const a = await first();
    await expect(svc.publish(actor, { artifactId: a.id, project: 'p', baseVersion: 1, title: '  ', files: [] }))
      .rejects.toBeInstanceOf(ValidationError);
    expect(await svc.versions(a.id)).toHaveLength(1);
  });

  test('unchanged files reuse the blob', async () => {
    const a = await first([html('index.html', 'same'), html('b.txt', 'x')]);
    await svc.publish(actor, { artifactId: a.id, project: 'p', baseVersion: 1, files: [html('b.txt', 'y')] });
    const v1 = await meta.listFiles(a.id, 1);
    const v2 = await meta.listFiles(a.id, 2);
    const hash = (rows: typeof v1) => rows.find((f) => f.path === 'index.html')?.hash;
    expect(hash(v1)).toMatch(/^[0-9a-f]{64}$/);
    expect(hash(v2)).toBe(hash(v1));
  });

  test('a stale baseVersion conflicts and names the current version and author', async () => {
    const a = await first();
    await svc.publish(actor, { artifactId: a.id, project: 'p', baseVersion: 1, files: [html('x.txt', 'y')] });
    const attempt = svc.publish(other, { artifactId: a.id, project: 'p', baseVersion: 1, files: [html('z.txt', 'z')] });
    await expect(attempt).rejects.toThrow(/version 2.*a@x\.com/);
    await expect(attempt).rejects.toBeInstanceOf(ConflictError);
  });

  test('an update without baseVersion fails unless force is set', async () => {
    const a = await first();
    await expect(svc.publish(actor, { artifactId: a.id, project: 'p', files: [html('x.txt', 'y')] }))
      .rejects.toThrow(/base_version/);
    const b = await svc.publish(actor, { artifactId: a.id, project: 'p', force: true, files: [html('x.txt', 'y')] });
    expect(b.currentVersion).toBe(2);
    const c = await svc.publish(actor, { artifactId: a.id, project: 'p', baseVersion: 1, force: true, files: [html('w.txt', 'w')] });
    expect(c.currentVersion).toBe(3);
  });

  test('updating an unknown artifact is a NotFoundError', async () => {
    await expect(svc.publish(actor, { artifactId: 'nope', project: 'p', baseVersion: 1, files: [html('a.txt', 'a')] }))
      .rejects.toBeInstanceOf(NotFoundError);
  });

  test('two publishes with the same baseVersion yield one version and one conflict', async () => {
    const a = await first();
    const pub = (n: number) => svc.publish(actor, { artifactId: a.id, project: 'p', baseVersion: 1, files: [html(`f${n}.txt`, `${n}`)] });
    const r = await Promise.allSettled([pub(1), pub(2)]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const rejected = r.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ConflictError);
    expect(await svc.versions(a.id)).toHaveLength(2);
  });

  test.each(['../x', '/abs', 'a\\b', '', 'a//b', 'a/../b', 'x'.repeat(513)])(
    'hostile path %j is rejected and nothing is stored', async (bad) => {
      const a = await first();
      await expect(svc.publish(actor, { artifactId: a.id, project: 'p', baseVersion: 1, files: [html(bad, 'x')] }))
        .rejects.toBeInstanceOf(ValidationError);
      expect(await svc.versions(a.id)).toHaveLength(1);
    },
  );

  test('a duplicate path in one call is rejected', async () => {
    const a = await first();
    await expect(svc.publish(actor, { artifactId: a.id, project: 'p', baseVersion: 1, files: [html('a', '1'), html('a', '2')] }))
      .rejects.toBeInstanceOf(ValidationError);
  });

  test('a file over 10 MB or a publish over 50 MB is rejected', async () => {
    const big = (path: string, n: number): FileInput => ({ path, content: new Uint8Array(n) });
    await expect(first([html('index.html', 'x'), big('big.bin', 10 * MB + 1)])).rejects.toThrow(/10 MB/);
    await expect(first([html('index.html', 'x'), big('ok.bin', 10 * MB)])).resolves.toBeDefined();
    const six = Array.from({ length: 6 }, (_, i) => big(`f${i}.bin`, 9 * MB));
    await expect(svc.publish(actor, { project: 'p', title: 'T2', files: [html('index.html', 'x'), ...six] }))
      .rejects.toThrow(/50 MB/);
    expect((await svc.list()).artifacts).toHaveLength(1);
  });

  test('a null-content file does not count toward the limits and a missing one is ignored', async () => {
    const a = await first();
    const b = await svc.publish(actor, {
      artifactId: a.id, project: 'p', baseVersion: 1, files: [{ path: 'ghost.txt', content: null }],
    });
    expect(await paths(b.id)).toEqual(['index.html']);
  });
});

describe('edit', () => {
  test('edit applies replacements in order and publishes', async () => {
    const a = await first([html('index.html', '<p>alpha beta</p>')]);
    const b = await svc.edit(other, {
      artifactId: a.id, path: 'index.html', baseVersion: 1, label: 'rename',
      edits: [{ oldStr: 'alpha', newStr: 'gamma' }, { oldStr: 'gamma beta', newStr: 'done' }],
    });
    expect(b.currentVersion).toBe(2);
    expect((await svc.read(a.id, { paths: ['index.html'] })).contents['index.html']).toBe('<p>done</p>');
    expect((await svc.versions(a.id))[0]?.label).toBe('rename');
  });

  test('edit fails when oldStr occurs zero times or twice, and publishes nothing', async () => {
    const a = await first([html('index.html', 'x x y')]);
    const run = (oldStr: string) => svc.edit(actor, {
      artifactId: a.id, path: 'index.html', baseVersion: 1, edits: [{ oldStr, newStr: 'z' }],
    });
    // Messages name the field as callers send it: old_str.
    await expect(run('q')).rejects.toThrow(/old_str not found/);
    await expect(run('x')).rejects.toThrow(/old_str occurs 2 times/);
    await expect(run('')).rejects.toThrow(/empty old_str/);
    expect(await svc.versions(a.id)).toHaveLength(1);
  });

  test('edit rejects a file that is not valid UTF-8', async () => {
    const a = await first([html('index.html', 'x'), { path: 'b.bin', content: new Uint8Array([0xff, 0xfe, 0x00]) }]);
    await expect(svc.edit(actor, {
      artifactId: a.id, path: 'b.bin', baseVersion: 1, edits: [{ oldStr: 'a', newStr: 'b' }],
    })).rejects.toThrow(/UTF-8/);
  });

  test('edit of an unknown artifact or path is a NotFoundError', async () => {
    const a = await first();
    await expect(svc.edit(actor, { artifactId: 'nope', path: 'index.html', baseVersion: 1, edits: [{ oldStr: 'a', newStr: 'b' }] }))
      .rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.edit(actor, { artifactId: a.id, path: 'no.txt', baseVersion: 1, edits: [{ oldStr: 'a', newStr: 'b' }] }))
      .rejects.toBeInstanceOf(NotFoundError);
  });

  test('edit with no replacements is rejected', async () => {
    const a = await first();
    await expect(svc.edit(actor, { artifactId: a.id, path: 'index.html', baseVersion: 1, edits: [] }))
      .rejects.toBeInstanceOf(ValidationError);
  });

  test('edit with a stale baseVersion conflicts', async () => {
    const a = await first();
    await svc.publish(actor, { artifactId: a.id, project: 'p', baseVersion: 1, files: [html('x.txt', 'y')] });
    await expect(svc.edit(other, {
      artifactId: a.id, path: 'index.html', baseVersion: 1, edits: [{ oldStr: 'a', newStr: 'b' }],
    })).rejects.toBeInstanceOf(ConflictError);
  });
});

describe('read, file, list', () => {
  test('read returns requested file text and an older version on request', async () => {
    const a = await first([html('index.html', 'old'), html('a.txt', 'A')]);
    await svc.publish(actor, { artifactId: a.id, project: 'p', baseVersion: 1, files: [html('index.html', 'new')] });
    const now = await svc.read(a.id, { paths: ['index.html'] });
    expect(now.contents).toEqual({ 'index.html': 'new' });
    expect(now.currentVersion).toBe(2);
    expect((await svc.read(a.id)).contents).toEqual({});
    const old = await svc.read(a.id, { version: 1, paths: ['index.html', 'a.txt'] });
    expect(old.contents).toEqual({ 'index.html': 'old', 'a.txt': 'A' });
  });

  test('read fails for unknown artifacts, versions, and paths, and for non-UTF-8 text', async () => {
    const a = await first([html('index.html', 'x'), { path: 'b.bin', content: new Uint8Array([0xff, 0xfe]) }]);
    await expect(svc.read('nope')).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.read(a.id, { version: 9 })).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.read(a.id, { paths: ['zzz'] })).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.read(a.id, { paths: ['b.bin'] })).rejects.toBeInstanceOf(ValidationError);
  });

  test('file returns bytes and content type, or null when unknown', async () => {
    const a = await first();
    const f = await svc.file(a.id, undefined, 'index.html');
    expect(dec.decode(f?.bytes)).toBe('<h1>a</h1>');
    expect(f?.contentType).toBe('text/html; charset=utf-8');
    expect(await svc.file(a.id, 1, 'index.html')).not.toBeNull();
    expect(await svc.file(a.id, 7, 'index.html')).toBeNull();
    expect(await svc.file(a.id, undefined, 'nope')).toBeNull();
    expect(await svc.file('nope', undefined, 'index.html')).toBeNull();
  });

  test('an explicit contentType overrides the extension', async () => {
    const a = await first([html('index.html', 'x'), { path: 'd.dat', content: enc.encode('1'), contentType: 'text/plain' }]);
    expect((await svc.file(a.id, undefined, 'd.dat'))?.contentType).toBe('text/plain');
  });

  test('list returns views for all artifacts or one project, and projects counts them', async () => {
    await first();
    await svc.publish(actor, { project: 'q', createProject: true, title: 'Q', files: [html('index.html', 'q')] });
    expect((await svc.list()).artifacts).toHaveLength(2);
    const inP = (await svc.list({ project: 'p' })).artifacts;
    expect(inP).toHaveLength(1);
    expect(inP[0]).not.toHaveProperty('files');
    expect(inP[0]?.lastAuthor).toEqual({ account: 'a@x.com', machine: 'laptop' });
    expect(inP[0]?.url).toBe(`http://content.test/a/${inP[0]?.id}/`);
    const projects = await svc.projects();
    expect(projects.map((p) => [p.slug, p.artifactCount])).toEqual([['p', 1], ['q', 1]]);
  });
});

test('list makes the same number of store calls for one artifact or many', async () => {
  let calls = 0;
  const counting = new Proxy(meta, {
    get: (target, key) => {
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? (...args: unknown[]) => { calls += 1; return value.apply(target, args); } : value;
    },
  });
  const listing = createService({
    meta: counting, blobs, now: () => new Date(), newId: () => 'x', engine: openNodeEngine(join(dir, 'dbs')), contentUrl: 'http://content.test' });
  for (let i = 0; i < 21; i++) await first();
  expect((await listing.list({ project: 'p' })).artifacts).toHaveLength(21);
  expect(calls).toBe(1);
});

describe('list paging', () => {
  test('pages cover every artifact once, and the last page has no cursor', async () => {
    const made = new Set<string>();
    for (let i = 0; i < 5; i++) made.add((await first()).id);
    const seen: string[] = [];
    let cursor: string | undefined;
    const sizes: number[] = [];
    do {
      const page = await svc.list({ limit: 2, ...(cursor && { cursor }) });
      sizes.push(page.artifacts.length);
      seen.push(...page.artifacts.map((a) => a.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(sizes).toEqual([2, 2, 1]);
    expect(new Set(seen)).toEqual(made);
    expect(seen).toHaveLength(5);
  });

  test('a page that ends exactly at the last artifact has no cursor', async () => {
    await first();
    await first();
    expect((await svc.list({ limit: 2 })).nextCursor).toBeNull();
  });

  test('the default page holds 50 artifacts', async () => {
    for (let i = 0; i < 51; i++) await first();
    const page = await svc.list();
    expect(page.artifacts).toHaveLength(50);
    expect(page.nextCursor).not.toBeNull();
  });

  test.each([0, -1, 1.5, 201, Number.NaN])('limit %s is rejected', async (limit) => {
    await expect(svc.list({ limit })).rejects.toThrow(ValidationError);
  });

  test.each(['', 'nope', '2026-01-01_abc', '2026-01-01T00:00:00.000Z_'])('cursor %j is rejected', async (cursor) => {
    await expect(svc.list({ cursor })).rejects.toThrow(ValidationError);
  });

  test('a search with too many words is rejected', async () => {
    await expect(svc.list({ query: 'w '.repeat(11) })).rejects.toThrow(ValidationError);
    expect((await svc.list({ query: '   ' })).artifacts).toEqual([]);
  });
});

describe('remove', () => {
  test('remove deletes rows and unreferenced blobs, keeping shared blobs', async () => {
    const a = await first([html('index.html', 'unique-one'), html('s.txt', 'shared')]);
    const b = await svc.publish(actor, { project: 'p', title: 'B', files: [html('index.html', 'other'), html('s.txt', 'shared')] });
    const hashes = new Map((await meta.listFiles(a.id, 1)).map((f) => [f.path, f.hash]));
    await svc.remove(other, a.id);
    expect(await meta.getArtifact(a.id)).toBeNull();
    expect(await blobs.get(hashes.get('index.html') as string)).toBeNull();
    expect(await blobs.get(hashes.get('s.txt') as string)).not.toBeNull();
    expect((await svc.list()).artifacts).toHaveLength(1);
    expect(b.id).not.toBe(a.id);
  });

  test('remove succeeds when a blob delete fails', async () => {
    const a = await first();
    const failing: BlobStore = { ...blobs, delete: async () => { throw new Error('disk gone'); } };
    const s2 = createService({
      meta, blobs: failing, engine: openNodeEngine(join(dir, 'dbs2')), now: () => new Date(), newId: () => 'zzzzzzzzzzzz', contentUrl: 'http://c',
    });
    await expect(s2.remove(actor, a.id)).resolves.toBeUndefined();
    expect(await meta.getArtifact(a.id)).toBeNull();
  });

  test('remove of an unknown artifact is a NotFoundError', async () => {
    await expect(svc.remove(actor, 'nope')).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('audit and versions', () => {
  test('each write adds an audit entry with account, machine, action, and target', async () => {
    const a = await first();
    await svc.edit(other, { artifactId: a.id, path: 'index.html', baseVersion: 1, edits: [{ oldStr: 'a', newStr: 'b' }] });
    await svc.publish(actor, { artifactId: a.id, project: 'p', baseVersion: 2, files: [html('x.txt', 'x')] });
    await svc.remove(other, a.id);
    const rows = (await meta.listAudit(50)).map((e) => [e.action, e.account, e.machine, e.target]).reverse();
    expect(rows).toEqual([
      ['project.create', 'a@x.com', 'laptop', 'p'],
      ['artifact.publish', 'a@x.com', 'laptop', a.id],
      ['artifact.edit', 'b@x.com', 'desktop', a.id],
      ['artifact.publish', 'a@x.com', 'laptop', a.id],
      ['artifact.delete', 'b@x.com', 'desktop', a.id],
    ]);
  });

  test('versions record hostname and directory from the actor', async () => {
    const a = await first();
    await svc.publish(other, { artifactId: a.id, project: 'p', baseVersion: 1, label: 'second', files: [html('x', 'x')] });
    const [v2, v1] = await svc.versions(a.id);
    expect(v1).toMatchObject({ number: 1, hostname: 'host1', directory: '/work/a', account: 'a@x.com', label: null });
    expect(v2).toMatchObject({ number: 2, hostname: null, directory: null, account: 'b@x.com', label: 'second' });
    expect(v1?.createdAt).toBe('2026-01-02T03:04:05.000Z');
  });
});
