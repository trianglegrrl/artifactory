import { beforeEach, describe, expect, test } from 'vitest';
import { ConflictError, ValidationError } from '../../src/core/errors';
import type { Artifact, ArtifactFilter, FileRow, MetadataStore, Version } from '../../src/core/types';

const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-02T00:00:00.000Z';
const T2 = '2026-01-03T00:00:00.000Z';

const artifact = (id: string, project = 'p1', over: Partial<Artifact> = {}): Artifact => ({
  id, project, title: `Title ${id}`, description: 'desc', currentVersion: 1, createdAt: T0, updatedAt: T0, ...over,
});

const version = (artifactId: string, number = 1, over: Partial<Version> = {}): Version => ({
  artifactId, number, label: null, account: 'a@example.com', machine: 'm1',
  hostname: 'host', directory: '/work', createdAt: T0, ...over,
});

const file = (artifactId: string, path: string, hash: string, v = 1): FileRow => ({
  artifactId, version: v, path, contentType: 'text/html', size: 10, hash,
});

export function describeMetadataStore(name: string, make: () => Promise<MetadataStore>): void {
  describe(`MetadataStore contract: ${name}`, () => {
    let store: MetadataStore;

    beforeEach(async () => {
      store = await make();
      await store.createProject({ slug: 'p1', name: 'Project One', createdAt: T0 });
    });

    test('createVersion stores artifact, version, and files', async () => {
      const a = artifact('a1');
      const files = [file('a1', 'index.html', 'h1'), file('a1', 'app.js', 'h2')];
      await store.createVersion(a, version('a1', 1, { label: 'first' }), files);
      expect(await store.getArtifact('a1')).toEqual(a);
      expect(await store.listVersions('a1')).toEqual([version('a1', 1, { label: 'first' })]);
      const stored = await store.listFiles('a1', 1);
      expect([...stored].sort((x, y) => x.path.localeCompare(y.path))).toEqual(
        [...files].sort((x, y) => x.path.localeCompare(y.path)),
      );
    });

    test('createVersion updates the artifact row for a later version and lists newest first', async () => {
      await store.createVersion(artifact('a1'), version('a1', 1), [file('a1', 'index.html', 'h1')]);
      const next = artifact('a1', 'p1', { currentVersion: 2, title: 'Renamed', updatedAt: T1 });
      await store.createVersion(next, version('a1', 2, { createdAt: T1 }), [file('a1', 'index.html', 'h3', 2)]);
      expect(await store.getArtifact('a1')).toEqual(next);
      expect((await store.listVersions('a1')).map((v) => v.number)).toEqual([2, 1]);
      expect((await store.listFiles('a1', 1))[0]?.hash).toBe('h1');
    });

    test('createVersion stores more files than one statement can bind', async () => {
      const files = Array.from({ length: 120 }, (_, i) => file('a1', `f${i}.txt`, `h${i}`));
      await store.createVersion(artifact('a1'), version('a1'), files);
      expect(await store.listFiles('a1', 1)).toHaveLength(120);
    });

    test('createVersion rejects a duplicate version number', async () => {
      const files = [file('a1', 'index.html', 'h1')];
      await store.createVersion(artifact('a1'), version('a1'), files);
      await expect(store.createVersion(artifact('a1'), version('a1'), files)).rejects.toBeInstanceOf(ConflictError);
      expect(await store.listVersions('a1')).toHaveLength(1);
    });

    test('a failed createVersion writes nothing', async () => {
      await store.createVersion(artifact('a1'), version('a1'), [file('a1', 'index.html', 'h1')]);
      const changed = artifact('a1', 'p1', { title: 'Changed', currentVersion: 2, updatedAt: T1 });
      await expect(
        store.createVersion(changed, version('a1', 1), [file('a1', 'extra.html', 'h9', 1)]),
      ).rejects.toBeInstanceOf(ConflictError);
      expect((await store.getArtifact('a1'))?.title).toBe('Title a1');
      expect((await store.listFiles('a1', 1)).map((f) => f.path)).toEqual(['index.html']);
    });

    test('a duplicate path in one createVersion call is rejected as invalid, not as a version conflict', async () => {
      const files = [file('a1', 'index.html', 'h1'), file('a1', 'index.html', 'h2')];
      const err = await store.createVersion(artifact('a1'), version('a1'), files).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).not.toMatch(/already exists/);
      expect(await store.getArtifact('a1')).toBeNull();
      expect(await store.listVersions('a1')).toEqual([]);
    });

    test('a non-unique constraint failure is not reported as a conflict', async () => {
      const bad = { ...artifact('a1'), title: null as unknown as string };
      const err = await store.createVersion(bad, version('a1'), []).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(ConflictError);
      expect(await store.listVersions('a1')).toEqual([]);
    });

    test('listArtifacts filters by project and returns newest first', async () => {
      await store.createProject({ slug: 'p2', name: 'Two', createdAt: T0 });
      await store.createVersion(artifact('old', 'p1', { updatedAt: T0 }), version('old'), []);
      await store.createVersion(artifact('new', 'p1', { updatedAt: T2 }), version('new'), []);
      await store.createVersion(artifact('other', 'p2', { updatedAt: T1 }), version('other'), []);
      expect((await store.listArtifacts({ project: 'p1', limit: 10 })).map((a) => a.id)).toEqual(['new', 'old']);
      expect((await store.listArtifacts({ limit: 10 })).map((a) => a.id)).toEqual(['new', 'other', 'old']);
    });

    test('listArtifacts returns the author of each current version in one call', async () => {
      await store.createVersion(artifact('a1'), version('a1', 1, { account: 'old@example.com', machine: 'm1' }), []);
      const next = artifact('a1', 'p1', { currentVersion: 2, updatedAt: T1 });
      await store.createVersion(next, version('a1', 2, { account: 'new@example.com', machine: 'm2' }), []);
      await store.createVersion(artifact('a2'), version('a2', 1, { account: 'b@example.com', machine: 'm3' }), []);
      expect(await store.listArtifacts({ project: 'p1', limit: 10 })).toEqual([
        { ...next, lastAuthor: { account: 'new@example.com', machine: 'm2' } },
        { ...artifact('a2'), lastAuthor: { account: 'b@example.com', machine: 'm3' } },
      ]);
    });

    describe('listArtifacts filters', () => {
      const ids = async (filter: Omit<ArtifactFilter, 'limit'>, limit = 10) =>
        (await store.listArtifacts({ ...filter, limit })).map((a) => a.id);

      beforeEach(async () => {
        await store.createVersion(
          artifact('a', 'p1', { title: 'Load Test', description: 'December latency', updatedAt: T0 }),
          version('a', 1, { account: 'Ann@example.com' }), [],
        );
        await store.createVersion(
          artifact('b', 'p1', { title: '100% done_ok', description: 'load notes', updatedAt: T1 }),
          version('b', 1, { account: 'bob@example.com' }), [],
        );
        await store.createVersion(
          artifact('c', 'p1', { title: 'Roadmap', description: '', updatedAt: T1 }),
          version('c', 1, { account: 'bob@example.com' }), [],
        );
      });

      test('every word must appear in the title or description, in any letter case', async () => {
        expect(await ids({ words: ['load'] })).toEqual(['b', 'a']);
        expect(await ids({ words: ['LOAD', 'december'] })).toEqual(['a']);
        expect(await ids({ words: ['load', 'missing'] })).toEqual([]);
        expect(await ids({ words: [] })).toEqual(['c', 'b', 'a']);
      });

      test('a word is matched literally, wildcards and long words included', async () => {
        expect(await ids({ words: ['%'] })).toEqual(['b']);
        expect(await ids({ words: ['e_o'] })).toEqual(['b']);
        expect(await ids({ words: ["'; DROP TABLE artifacts; --"] })).toEqual([]);
        expect(await ids({ words: ['x'.repeat(200)] })).toEqual([]);
      });

      test('author matches the account of the current version, in any letter case', async () => {
        expect(await ids({ author: 'ann@EXAMPLE.com' })).toEqual(['a']);
        await store.createVersion(
          artifact('a', 'p1', { currentVersion: 2, updatedAt: T2 }), version('a', 2, { account: 'bob@example.com' }), [],
        );
        expect(await ids({ author: 'ann@example.com' })).toEqual([]);
      });

      test('updatedSince is inclusive and updatedBefore is exclusive', async () => {
        expect(await ids({ updatedSince: T1 })).toEqual(['c', 'b']);
        expect(await ids({ updatedBefore: T1 })).toEqual(['a']);
        expect(await ids({ updatedSince: T0, updatedBefore: T1 })).toEqual(['a']);
      });

      test('after continues past a row, including rows with the same time', async () => {
        expect(await ids({}, 1)).toEqual(['c']);
        expect(await ids({ after: { updatedAt: T1, id: 'c' } }, 1)).toEqual(['b']);
        expect(await ids({ after: { updatedAt: T1, id: 'b' } })).toEqual(['a']);
        expect(await ids({ after: { updatedAt: T0, id: 'a' } })).toEqual([]);
      });

      test('filters combine', async () => {
        expect(await ids({ project: 'p1', words: ['load'], author: 'bob@example.com', updatedSince: T1 })).toEqual(['b']);
        expect(await ids({ project: 'p2', words: ['load'] })).toEqual([]);
      });
    });

    test('deleteArtifact returns only unreferenced hashes', async () => {
      await store.createVersion(artifact('a1'), version('a1'), [file('a1', 'a.txt', 'shared'), file('a1', 'b.txt', 'only-a1')]);
      await store.createVersion(artifact('a2'), version('a2'), [file('a2', 'a.txt', 'shared')]);
      expect(await store.deleteArtifact('a1')).toEqual(['only-a1']);
      expect(await store.getArtifact('a1')).toBeNull();
      expect(await store.listVersions('a1')).toEqual([]);
      expect(await store.listFiles('a1', 1)).toEqual([]);
      expect(await store.getArtifact('a2')).not.toBeNull();
    });

    test('deleteArtifact handles an artifact with more hashes than one statement can bind', async () => {
      const files = Array.from({ length: 250 }, (_, i) => file('a1', `f${i}`, `h${i}`));
      await store.createVersion(artifact('a1'), version('a1'), files);
      expect(await store.deleteArtifact('a1')).toHaveLength(250);
    });

    test('deleteArtifact on an unknown id returns no hashes', async () => {
      expect(await store.deleteArtifact('missing')).toEqual([]);
    });

    test('listProjects counts artifacts and databases', async () => {
      await store.createProject({ slug: 'empty', name: 'Empty', createdAt: T1 });
      await store.createVersion(artifact('a1', 'p1', { updatedAt: T1 }), version('a1'), []);
      await store.createVersion(artifact('a2', 'p1', { updatedAt: T2 }), version('a2'), []);
      await store.createDatabase({ id: 'd1', project: 'p1', name: 'main', account: 'a', machine: 'm', createdAt: T0 });
      const byslug = Object.fromEntries((await store.listProjects()).map((p) => [p.slug, p]));
      expect(byslugCounts(byslug['p1'])).toEqual([2, 1, T2]);
      expect(byslugCounts(byslug['empty'])).toEqual([0, 0, T1]);
    });

    test('createDatabase rejects a duplicate name in one project', async () => {
      await store.createProject({ slug: 'p2', name: 'Two', createdAt: T0 });
      const d = { id: 'd1', project: 'p1', name: 'main', account: 'a', machine: 'm', createdAt: T0 };
      await store.createDatabase(d);
      await expect(store.createDatabase({ ...d, id: 'd2' })).rejects.toBeInstanceOf(ConflictError);
      await store.createDatabase({ ...d, id: 'd3', project: 'p2' });
      expect(await store.getDatabase('p1', 'main')).toEqual(d);
      expect(await store.listDatabases('p1')).toEqual([d]);
    });

    test('deleteDatabase removes the record', async () => {
      await store.createDatabase({ id: 'd1', project: 'p1', name: 'main', account: 'a', machine: 'm', createdAt: T0 });
      await store.deleteDatabase('d1');
      expect(await store.getDatabase('p1', 'main')).toBeNull();
    });

    test('createProject rejects a duplicate slug', async () => {
      await expect(store.createProject({ slug: 'p1', name: 'Again', createdAt: T1 })).rejects.toBeInstanceOf(ConflictError);
    });

    test('useCode returns true once, then false', async () => {
      expect(await store.useCode('nonce-1', T2)).toBe(true);
      expect(await store.useCode('nonce-1', T2)).toBe(false);
      expect(await store.useCode('nonce-2', T2)).toBe(true);
    });

    test('listAudit returns newest first, capped by limit', async () => {
      for (const [i, at] of [T0, T2, T1].entries()) {
        await store.addAudit({ at, machine: 'm', account: 'a', action: 'publish', target: `t${i}`, detail: i === 0 ? 'x' : null });
      }
      const all = await store.listAudit(10);
      expect(all.map((e) => e.at)).toEqual([T2, T1, T0]);
      expect(all[2]?.detail).toBe('x');
      expect(all[0]?.detail).toBeNull();
      expect(await store.listAudit(2)).toHaveLength(2);
    });
  });
}

function byslugCounts(p: { artifactCount: number; databaseCount: number; updatedAt: string } | undefined) {
  return [p?.artifactCount, p?.databaseCount, p?.updatedAt];
}
