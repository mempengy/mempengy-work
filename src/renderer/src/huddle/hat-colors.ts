import { theme } from '../../../themes/active';

/** The colours a huddle member wears. Colour 1 is the persona's own; expert hats use 2 to 8 (see `Hat.color`). */
export const HAT_COLORS = theme.colors.members;

/** The colour for a hat colour number (1 to 8). Anything else falls back to the second colour. */
export const colorOf = (hatColor: number): string => HAT_COLORS[hatColor - 1] ?? HAT_COLORS[1];
