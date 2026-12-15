import { artifactUrl, type ArtifactDeps, type ArtifactSummary } from './artifacts';
import { ValidationError } from './errors';
import type { ArtifactFilter, ListPosition } from './types';

export const LIST_LIMITS = { defaultPage: 50, maxPage: 200, query: 200, words: 10, project: 63, author: 320, cursor: 300 } as const;

/** `<updatedAt>_<id>` of the last artifact on a page. */
const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)_(.+)$/;

export type ListInput = {
  project?: string;
  /** Words that must all appear in the title or description, in any letter case. */
  query?: string;
  /** Account that published the current version. */
  author?: string;
  /** ISO timestamp, inclusive. */
  updatedSince?: string;
  /** ISO timestamp, exclusive. */
  updatedBefore?: string;
  limit?: number;
  cursor?: string;
};

/** One page of artifacts; nextCursor is null on the last page. */
export type ArtifactList = { artifacts: ArtifactSummary[]; nextCursor: string | null };

function parseCursor(cursor: string): ListPosition {
  const [, updatedAt, id] = CURSOR.exec(cursor) ?? [];
  if (!updatedAt || !id) throw new ValidationError('cursor must be the nextCursor value of an earlier page.');
  return { updatedAt, id };
}

function parseWords(query: string): string[] {
  if (query.length > LIST_LIMITS.query) {
    throw new ValidationError(`A search is limited to ${LIST_LIMITS.query} characters.`);
  }
  const words = query.split(/\s+/).filter((w) => w !== '');
  if (words.length > LIST_LIMITS.words) throw new ValidationError(`A search is limited to ${LIST_LIMITS.words} words.`);
  return words;
}

function parseLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMITS.maxPage) {
    throw new ValidationError(`limit must be a whole number from 1 to ${LIST_LIMITS.maxPage}.`);
  }
  return limit;
}

function toFilter(input: ListInput): Omit<ArtifactFilter, 'limit'> {
  const { project, query, author, updatedSince, updatedBefore, cursor } = input;
  return {
    ...(project !== undefined && { project }),
    ...(query !== undefined && { words: parseWords(query) }),
    ...(author !== undefined && { author }),
    ...(updatedSince !== undefined && { updatedSince }),
    ...(updatedBefore !== undefined && { updatedBefore }),
    ...(cursor !== undefined && { after: parseCursor(cursor) }),
  };
}

/** Lists artifacts, most recently updated first, one page at a time. */
export async function list(d: ArtifactDeps, input: ListInput = {}): Promise<ArtifactList> {
  const limit = parseLimit(input.limit ?? LIST_LIMITS.defaultPage);
  // One extra row tells whether another page follows.
  const rows = await d.meta.listArtifacts({ ...toFilter(input), limit: limit + 1 });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    artifacts: page.map((a) => ({ ...a, url: artifactUrl(d.contentUrl, a.id) })),
    nextCursor: rows.length > limit && last ? `${last.updatedAt}_${last.id}` : null,
  };
}
