import { copy } from '@mempengy/shared/features/code-review/copy';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago something happened, in the short form a review thread shows: "just now", "5m ago", "2h ago", "3d ago", then a date. */
export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  const elapsed = Math.max(0, now - timestamp);
  if (elapsed < MINUTE) {
    return copy.time.justNow;
  }

  if (elapsed < HOUR) {
    return copy.time.minutesAgo(Math.floor(elapsed / MINUTE));
  }

  if (elapsed < DAY) {
    return copy.time.hoursAgo(Math.floor(elapsed / HOUR));
  }

  if (elapsed < 30 * DAY) {
    return copy.time.daysAgo(Math.floor(elapsed / DAY));
  }

  return new Date(timestamp).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** The same short age a list row shows beside a pull request. */
export const relativeAge = formatRelativeTime;

const FRESH_MS = 3000;

/** Whether something was made just now, so a card that is drawn for the first time can ease in, and one redrawn on scroll does not. */
export function isFresh(createdAt: number, now = Date.now()): boolean {
  return now - createdAt < FRESH_MS;
}
