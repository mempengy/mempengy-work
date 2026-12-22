import { copy } from '../../../themes/active';

/** "42s", "3m 05s", "2h 10m": how long something has run. `end` of null means it is still running. */
export function elapsed(start: number, end: number | null): string {
  const s = Math.max(0, Math.round(((end ?? Date.now()) - start) / 1000));
  if (s < 60) {
    return copy.common.time.seconds(s);
  }

  if (s < 3600) {
    return copy.common.time.minutesSeconds(Math.floor(s / 60), s % 60);
  }

  return copy.common.time.hoursMinutes(Math.floor(s / 3600), Math.floor((s % 3600) / 60));
}

/** "Dec 20, 09:41": a timestamp for lists. Without the time, "Dec 20". The year shows when it is not this one. */
export function when(t: number, time = true): string {
  const d = new Date(t);
  const year = d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' as const };

  return d.toLocaleString([], { month: 'short', day: 'numeric', ...year, ...(time ? { hour: '2-digit', minute: '2-digit' } : {}) });
}

/** "just now", "5 min ago", "2 h ago", then the date. */
export function ago(t: number): string {
  const min = Math.floor((Date.now() - t) / 60_000);
  if (min < 1) {
    return copy.common.time.justNow;
  }

  if (min < 60) {
    return copy.common.time.minAgo(min);
  }

  if (min < 24 * 60) {
    return copy.common.time.hourAgo(Math.floor(min / 60));
  }

  return when(t, false);
}

export type Bounds = { x: number; y: number; width: number; height: number };

/** A DOMRect as whole pixels, the shape the main process positions a native view with. */
export const roundedBounds = (r: DOMRect): Bounds => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });

export const sameBounds = (a: Bounds | null, b: Bounds | null): boolean =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
