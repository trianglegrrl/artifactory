import { describe, expect, test } from 'vitest';
import { relativeTime } from '../../src/ui/time';

const NOW = new Date('2026-01-10T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('relativeTime', () => {
  test.each([
    [0, 'just now'],
    [59_000, 'just now'],
    [MIN, '1m ago'],
    [59 * MIN, '59m ago'],
    [2 * HOUR, '2h ago'],
    [23 * HOUR, '23h ago'],
    [DAY, '1d ago'],
    [45 * DAY, '45d ago'],
    [400 * DAY, '1y ago'],
  ])('%i ms ago reads %s', (ms, text) => {
    expect(relativeTime(ago(ms), NOW)).toBe(text);
  });

  test('a future time reads just now', () => {
    expect(relativeTime(new Date(NOW.getTime() + HOUR).toISOString(), NOW)).toBe('just now');
  });

  test('an unparsable time returns the input', () => {
    expect(relativeTime('nonsense', NOW)).toBe('nonsense');
  });
});
