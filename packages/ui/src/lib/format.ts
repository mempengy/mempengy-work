import { copy } from '@mempengy/themes/active';

/** "42s", "3m 5s", "2h 10m": a length of time. */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) {
    return copy.common.time.seconds(seconds);
  }

  if (seconds < 3600) {
    return copy.common.time.minutesSeconds(Math.floor(seconds / 60), seconds % 60);
  }

  return copy.common.time.hoursMinutes(Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60));
}

/** How long something has run. `end` of null means it is still running. */
export const elapsed = (start: number, end: number | null): string => duration((end ?? Date.now()) - start);

/** "Dec 20, 09:41": a timestamp for lists. Without the time, "Dec 20". The year shows when it is not this one. */
export function when(timestamp: number, time = true): string {
  const date = new Date(timestamp);
  const year = date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' as const };

  return date.toLocaleString([], { month: 'short', day: 'numeric', ...year, ...(time ? { hour: '2-digit', minute: '2-digit' } : {}) });
}

/** "just now", "5 min ago", "2 h ago", then the date. */
export function ago(timestamp: number): string {
  const min = Math.floor((Date.now() - timestamp) / 60_000);
  if (min < 1) {
    return copy.common.time.justNow;
  }

  if (min < 60) {
    return copy.common.time.minAgo(min);
  }

  if (min < 24 * 60) {
    return copy.common.time.hourAgo(Math.floor(min / 60));
  }

  return when(timestamp, false);
}

export type Bounds = { x: number; y: number; width: number; height: number };

/** A DOMRect as whole pixels, the shape the main process positions a native view with. */
export const roundedBounds = (rect: DOMRect): Bounds => ({
  x: Math.round(rect.x),
  y: Math.round(rect.y),
  width: Math.round(rect.width),
  height: Math.round(rect.height)
});

export const sameBounds = (left: Bounds | null, right: Bounds | null): boolean =>
  left === right || (!!left && !!right && left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height);
