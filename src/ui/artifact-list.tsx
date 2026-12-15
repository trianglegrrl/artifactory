import type { ArtifactSummary } from '../core/service';
import { relativeTime } from './time';

/** List filters as the query string carries them; an absent key means no filter. */
export type ListQuery = {
  q?: string; author?: string; updated_since?: string; updated_before?: string; project?: string; cursor?: string;
};

type ArtifactListProps = {
  /** Path of the page that shows the list; the form and the page links point back to it. */
  path: string;
  query: ListQuery;
  artifacts: ArtifactSummary[];
  nextCursor: string | null;
  now: Date;
  /** Why the filters were refused, when they were. */
  error?: string;
  /** Project slugs to choose from; leave out on a page that shows one project. */
  projects?: string[];
};

const FILTER_KEYS = ['q', 'author', 'updated_since', 'updated_before', 'project'] as const;

function pageHref(path: string, query: ListQuery, cursor?: string): string {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = query[key];
    if (value) params.set(key, value);
  }
  if (cursor) params.set('cursor', cursor);
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

/** A date input shows only a date, so a time from a hand-written URL is cut to its date. */
const dateOf = (value: string | undefined) => value?.slice(0, 10) ?? '';

function FilterForm({ path, query, projects }: Pick<ArtifactListProps, 'path' | 'query' | 'projects'>) {
  // An unknown project stays in the list, so the form shows why nothing matched.
  const slugs = projects && query.project && !projects.includes(query.project) ? [...projects, query.project] : projects;
  return (
    <form class="filters" method="get" action={path} role="search" aria-label="Filter artifacts">
      <label class="wide">Search <input type="search" name="q" value={query.q ?? ''} maxlength={200} /></label>
      {slugs && (
        <label>Project{' '}
          <select name="project">
            <option value="">All</option>
            {slugs.map((slug) => <option value={slug} selected={slug === query.project}>{slug}</option>)}
          </select>
        </label>
      )}
      <label>Last author <input type="text" name="author" value={query.author ?? ''} placeholder="you@example.com" /></label>
      <label>Updated since (UTC) <input type="date" name="updated_since" value={dateOf(query.updated_since)} /></label>
      <label>Updated before (UTC) <input type="date" name="updated_before" value={dateOf(query.updated_before)} /></label>
      <button type="submit">Filter</button>
      <a href={path}>Clear</a>
    </form>
  );
}

function Rows({ artifacts, now, showProject }: { artifacts: ArtifactSummary[]; now: Date; showProject: boolean }) {
  return (
    <ul class="rows">
      {artifacts.map((a) => (
        <li>
          <span class="main"><a href={`/artifacts/${encodeURIComponent(a.id)}`}>{a.title}</a></span>
          {showProject && <span class="meta"><a href={`/projects/${encodeURIComponent(a.project)}`}>{a.project}</a></span>}
          <span class="meta">v{a.currentVersion}</span>
          <span class="meta">{a.lastAuthor.machine} / {a.lastAuthor.account}</span>
          <span class="meta"><time datetime={a.updatedAt} title={a.updatedAt}>{relativeTime(a.updatedAt, now)}</time></span>
        </li>
      ))}
    </ul>
  );
}

function emptyMessage(query: ListQuery): string {
  if (query.cursor) return 'No more artifacts.';
  return FILTER_KEYS.some((key) => query[key]) ? 'No artifacts match these filters.' : 'No artifacts yet.';
}

/** The filter form, one page of artifacts, and links to other pages. */
export function ArtifactList({ path, query, artifacts, nextCursor, now, error, projects }: ArtifactListProps) {
  return (
    <>
      <FilterForm path={path} query={query} projects={projects} />
      {error !== undefined ? <p class="error" role="alert">{error}</p>
        : artifacts.length === 0 ? <p class="empty">{emptyMessage(query)}</p>
          : <Rows artifacts={artifacts} now={now} showProject={projects !== undefined} />}
      {(query.cursor || nextCursor) && (
        <nav class="pager" aria-label="Pages">
          {query.cursor && <a href={pageHref(path, query)}>First page</a>}
          {nextCursor && <a href={pageHref(path, query, nextCursor)} rel="next">Next page</a>}
        </nav>
      )}
    </>
  );
}
