const UNITS: [label: string, ms: number][] = [
  ['y', 365 * 24 * 60 * 60_000], ['d', 24 * 60 * 60_000], ['h', 60 * 60_000], ['m', 60_000],
];

/** Returns text like "2h ago" for `iso` as seen at `now`; times under a minute and future times read "just now". */
export function relativeTime(iso: string, now: Date): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  const elapsed = now.getTime() - then;
  for (const [label, ms] of UNITS) {
    if (elapsed >= ms) return `${Math.floor(elapsed / ms)}${label} ago`;
  }
  return 'just now';
}
