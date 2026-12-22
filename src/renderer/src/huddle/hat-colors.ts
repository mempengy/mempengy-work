/** The colours a huddle member wears. Colour 1 is the persona's own; expert hats use 2 to 8 (see `Hat.color`). */
export const HAT_COLORS = ['#7c3aed', '#e8590c', '#0ca678', '#1c3d8c', '#d6336c', '#f08c00', '#1098ad', '#5c940d']

/** The colour for a hat colour number (1 to 8). Anything else falls back to the second colour. */
export const colorOf = (n: number): string => HAT_COLORS[n - 1] ?? HAT_COLORS[1]
