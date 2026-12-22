import type { HeadwearId, OutfitId } from '../../avatar-ids';

/**
 * The parts a penguin member is dressed with, drawn on a 64 by 64 grid. A fragment marked `__C__` takes the member's colour when it is drawn.
 * Ids are stored on a hat (`Hat.avatar`), so renaming one would change the look of every member that wears it.
 */
export const HEADWEAR: Record<HeadwearId, string> = {
  none: '',
  'hard-hat': '<path d="M18 18 Q32 4 46 18 L46 22 L18 22Z" fill="#ffd43b"/>',
  'grad-cap': '<path d="M10 16 L32 8 L54 16 L32 24Z" fill="#212529"/><path d="M48 19 V30" stroke="#212529" stroke-width="1.5"/>',
  beret: '<ellipse cx="30" cy="14" rx="16" ry="6" fill="__C__"/>',
  headset:
    '<path d="M16 30 Q16 10 32 10 Q48 10 48 30" fill="none" stroke="#343a40" stroke-width="3"/><rect x="12" y="28" width="6" height="10" rx="2" fill="#343a40"/>',
  glasses:
    '<circle cx="26" cy="26" r="5" fill="none" stroke="#212529" stroke-width="1.8"/><circle cx="38" cy="26" r="5" fill="none" stroke="#212529" stroke-width="1.8"/><path d="M31 26 H33" stroke="#212529" stroke-width="1.8"/>'
};

export const OUTFITS: Record<OutfitId, string> = {
  none: '',
  'lab-coat': '<path d="M18 40 L32 36 L46 40 L46 58 L18 58 Z" fill="__C__"/>',
  'suit-tie': '<path d="M20 40 L32 46 L44 40 L44 58 L20 58Z" fill="__C__"/><path d="M32 46 L30 58 L34 58Z" fill="#c92a2a"/>',
  'hi-vis': '<path d="M18 46 H46 V50 H18Z" fill="#ffd43b"/><path d="M18 52 H46 V54 H18Z" fill="#f08c00"/>',
  apron: '<path d="M24 44 H40 V58 H24Z" fill="__C__"/>',
  scarf: '<path d="M20 38 Q32 46 44 38 L44 44 Q32 52 20 44Z" fill="__C__"/>'
};

/** The penguin's body, belly, eyes and beak, then the outfit and headwear, in that order. `color` tints the outfit, or the circle behind when there is none. */
const body = (color: string) =>
  `<ellipse cx="32" cy="36" rx="18" ry="22" fill="#2b2d42"/>` +
  `<ellipse cx="32" cy="40" rx="11" ry="15" fill="#ffffff"/>` +
  `<circle cx="26" cy="26" r="3" fill="#ffffff"/><circle cx="38" cy="26" r="3" fill="#ffffff"/>` +
  `<circle cx="26.5" cy="26.5" r="1.4" fill="#212529"/><circle cx="38.5" cy="26.5" r="1.4" fill="#212529"/>` +
  `<path d="M28 31 L36 31 L32 37 Z" fill="#f08c00"/>`;

export function penguinSvg(color: string, headwear: string, outfit: string): string {
  const tint = (fragment: string) => fragment.replaceAll('__C__', color);

  return (
    `<circle cx="32" cy="32" r="32" fill="${color}${outfit === 'none' ? '30' : '18'}"/>` +
    body(color) +
    tint(OUTFITS[outfit as OutfitId] ?? '') +
    tint(HEADWEAR[headwear as HeadwearId] ?? '')
  );
}
