/** "42s", "3m 05s", "2h 10m": how long something has run. `end` of null means it is still running. */
export function elapsed(start: number, end: number | null): string {
  const s = Math.max(0, Math.round(((end ?? Date.now()) - start) / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

/** "Dec 20, 09:41": a timestamp for lists. */
export const when = (t: number): string => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

export type Bounds = { x: number; y: number; width: number; height: number }

/** A DOMRect as whole pixels, the shape the main process positions a native view with. */
export const roundedBounds = (r: DOMRect): Bounds => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) })

export const sameBounds = (a: Bounds | null, b: Bounds | null): boolean =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height)
