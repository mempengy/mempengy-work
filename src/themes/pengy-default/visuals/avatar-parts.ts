import { normalizeLook, type AvatarLook, type EyewearId, type HeadwearId, type OutfitId, type PropId } from '../../avatar-ids';

/**
 * The parts of a penguin member, drawn on the logo's 32 unit grid: ink lines in the text color with a paper fill, so a part hides
 * what is behind it. The beak is the only other color. Ids are stored on a hat (`Hat.avatar`), so renaming one would change the look
 * of every member that wears it.
 */
const draw = (...pieces: string[]) => pieces.join('');

export const line = (path: string) => `<path fill="none" d="${path}"/>`;
export const shape = (path: string) => `<path d="${path}"/>`;
export const dot = (centerX: number, centerY: number, radius = 0.75) =>
  `<circle fill="var(--foreground)" stroke="none" cx="${centerX}" cy="${centerY}" r="${radius}"/>`;
const ring = (centerX: number, centerY: number, radius: number) => `<circle cx="${centerX}" cy="${centerY}" r="${radius}"/>`;

export const BODY =
  'M9.5 26.2C6.5 23.2 6.8 16.2 9.8 11.6C11.8 8.4 14.2 5.6 17.8 5.6C21 5.6 22.8 7.6 22.8 10.2C22.8 12 22 13 23.2 15.2C25.2 18.8 25.2 23.2 22.4 26.2';
export const WING = 'M13.5 14.5C11.2 17.2 11.6 21.2 14.8 23';

export const HEADWEAR: Record<HeadwearId, string> = {
  none: '',
  // Saved on older experts as headwear: drawn as eyewear (see normalizeLook).
  glasses: '',
  headset: draw(line('M14.8 9C14.6 4 19.5 2.6 22 6.2'), '<ellipse cx="14.8" cy="11" rx="1.5" ry="2.2"/>', line('M15.6 13c1.6 1.8 4 1.8 5.8.6')),
  beret: draw(line('M17.4 3V1.2'), shape('M12.4 7.6C11 4 16.5 2.2 20.6 3.2C24.4 4.1 24 6.7 22 6.6C18.6 5.8 15.4 6.2 12.4 7.6Z')),
  'hard-hat': draw(shape('M12.6 7.9C12.8 3.6 15.4 1.9 18 1.9C20.8 1.9 22.7 3.6 23 6.5Z'), line('M10.8 8.2L25.2 6.3M17.9 1.9V4.6')),
  'grad-cap': draw(shape('M13.6 5V8C16 6.6 20 6.2 22.5 7.2V5Z'), shape('M10 4.2L18 1L26 4.2L18 7Z'), line('M11.4 4.8V9'), dot(11.4, 9.4, 0.9)),
  'chef-hat': draw(
    shape('M13.4 7.7L12.9 4.2C10.2 3.6 10.6 .3 13.6 .5C14.6 -1.8 19 -2 20.2 0C23.4 -.6 24.6 2.8 22.2 4L22.5 6.6C19.6 5.7 16.2 6 13.4 7.7Z'),
    line('M16.4 3.6L16.6 1.9M19.6 3.4L19.5 1.8')
  ),
  'medic-cap': draw(shape('M13.2 7.6L13.4 2.6C16.4 1.2 19.6 1.2 22.4 2.4L22.7 6.6C19.6 5.6 16.2 6 13.2 7.6Z'), line('M18 2.5V4.9M16.8 3.7H19.2')),
  fedora: draw(shape('M13.2 6.8C13 3 14.4 1 16.6 2.1C18.4 .8 21 1 21.8 2.8L22.6 6Z'), line('M10.2 8.2C13.6 6.9 21.4 5.2 25.6 6.4M13.4 5.1L22.2 4.1')),
  cap: shape('M12.8 7.7C12.8 3.8 15.4 2.2 18 2.2C20.6 2.2 22.4 3.6 22.8 5.8L27.6 6.2C27.4 7.4 25 7.4 22.6 7C19 6.2 15.6 6.4 12.8 7.7Z'),
  'sun-hat': draw(shape('M13.2 6.6C13.2 3 15.2 1.6 17.8 1.6C20.4 1.6 22.2 2.8 22.6 5.4Z'), shape('M8.4 9C12 5.4 22.6 3.6 27.8 6.2C23.6 6.6 14 7.4 8.4 9Z')),
  beanie: draw(
    ring(17.4, 0.9, 1.3),
    shape('M13 6.4C13 3.6 15 2.2 17.8 2.2C20.4 2.2 22.2 3.4 22.6 5.4Z'),
    shape('M12.4 8L12.2 6.1C15.4 4.6 19.4 4.2 22.8 4.9L23 6.8C19.4 6 15.6 6.4 12.4 8Z')
  ),
  crown: shape('M13 7.4L11.8 2.6L15.3 4.5L17.4 .8L19.8 4L23.2 1.8L22.9 6.4C19.6 5.5 16.2 5.9 13 7.4Z'),
  'wizard-hat': draw(shape('M13.2 7L17.4 -1.4C18.4 -1.6 19.6 -.8 20.4 .2L18.9 .8L22.4 5.6Z'), line('M10.2 8.4C14 6.6 21.4 5 25.4 6'))
};
export const EYEWEAR: Record<EyewearId, string> = {
  none: '',
  glasses: draw('<circle fill="none" cx="19.2" cy="9.3" r="2.7"/>', line('M16.5 9.2L12 10.4')),
  shades: draw(
    '<path fill="var(--foreground)" stroke="none" d="M15.4 7.6H22.9C23 10.4 21.6 11.8 19.4 11.8C17.2 11.8 15.6 10.4 15.4 7.6Z"/>',
    line('M15.8 8.2L11.6 9.8')
  ),
  goggles: draw(line('M15.8 9L11.6 10.4'), '<rect fill="none" x="15.8" y="6.9" width="6.8" height="4.8" rx="2"/>'),
  monocle: draw('<circle fill="none" cx="19.2" cy="9.3" r="2.6"/>', line('M17.4 11.2C16 13 16.2 15 17.6 16.6'))
};
export const OUTFITS: Record<OutfitId, string> = {
  none: '',
  scarf: draw(
    shape('M15.6 15.6L13.8 21L16.4 21.6L18 16Z'),
    shape('M11.2 12.4C14.4 15 19.6 14.8 22.5 12.4C22.7 13.8 23 14.6 23.3 15.6C19.8 18 13.6 18 10.2 15Z')
  ),
  'suit-tie': draw(line('M17.6 14.8L19.4 18.6L18.6 26.2'), shape('M21.2 14.2L23 14.6L22.6 16.2L23.7 20.6L22 22.8L20.4 20.6L21.2 16.2Z')),
  'bow-tie': draw(shape('M20.9 14.6L17.4 12.8V17Z'), shape('M20.9 14.6L24.2 12.8V17Z'), dot(20.9, 14.7, 0.9), dot(20.9, 19.4, 0.6), dot(20.9, 22.4, 0.6)),
  'lab-coat': draw(line('M22.4 14L19.2 18.4L20 26.2M19.2 18.4L16.8 14.6M15.9 22.2H18.2'), dot(21.6, 20.4, 0.6), dot(21.9, 23.4, 0.6)),
  'hi-vis': line('M7.7 18.8C12.6 21 19.6 21 24.8 18.8M7.7 21.8C12.6 24 19.6 24 24.7 21.8M17.6 14.8L18.2 20.4'),
  apron: draw(
    line('M12.6 13L17.2 16.6'),
    shape('M17.2 16.6H23.8C25 19.6 24.8 23.6 22.4 26.2H15.6V20.4C16.8 20 17.2 18.6 17.2 16.6Z'),
    line('M18.4 20.8H22V23.2H18.4Z')
  ),
  stethoscope: draw(line('M13.6 13.4C14 17.4 16 19 18.2 18.6C20.8 18.2 22 16 22 13.6M17.6 18.8V20.8'), ring(17.6, 22.1, 1.4)),
  hoodie: draw(
    shape('M10.4 11.4C9 14.2 11 16.6 15.6 16.8C19.6 17 22.4 15.8 22.9 13.4C19.6 14.6 14 14.4 10.4 11.4Z'),
    line('M18.2 17V19.6M21 16.4V18.8M16.4 24.6L17.6 21.8H22.4L23.4 24.4')
  ),
  overalls: draw(
    line('M13.4 13.8L17 18.4M22.6 14.4L22.8 18.4'),
    shape('M17 18.4H24.3C24.8 21.4 24.4 24 22.4 26.2H9.5C8.4 25 7.8 23.6 7.6 21.8C11 23 14.6 23.2 17 22Z'),
    dot(18.7, 20.2, 0.6),
    dot(22.6, 20.2, 0.6)
  ),
  gown: draw(line('M16.4 14.8L15.4 26.2'), shape('M20 15L18 19.6L20.2 20.2L21 15.4Z'), shape('M21 15.4L21.4 20.2L23.4 19.4L22 14.8Z')),
  'tool-belt': draw(line('M7.7 20C12.6 22.2 19.6 22.2 24.8 20'), shape('M16.6 21H20.8V24.4C20.8 25.4 16.6 25.4 16.6 24.4Z'), line('M18 21V18.4M19.6 21V19.2')),
  badge: draw(line('M13.4 13.8L19 18.6L22.6 14.2'), '<rect x="16.8" y="18.6" width="4.4" height="5" rx=".7"/>', line('M18.3 21.6H19.7')),
  medal: draw(line('M15.6 14.2L18.8 19.2L22.4 14.2'), ring(18.8, 21.4, 2.1)),
  turtleneck: draw(
    shape('M12 11.6C14.8 14 19.4 13.8 22.4 11.8L22.9 14.4C19.8 16.6 14 16.6 10.8 14.2Z'),
    line('M15 14L14.8 15.4M18 14.2V15.6M20.6 13.6L20.8 15')
  )
};
export const PROPS: Record<PropId, string> = {
  none: '',
  magnifier: draw(line('M24.4 19.9L21.6 23.6'), ring(26.2, 17.6, 2.9)),
  clipboard: draw('<rect x="21.4" y="15.8" width="7" height="8.6" rx=".9"/>', shape('M23.4 14.9H26.4V16.9H23.4Z'), line('M23.3 19.4H26.5M23.3 21.8H25.4')),
  pencil: draw(shape('M21.2 24.2L21.9 21.2L27.6 14.6L29.6 16.4L24 23Z'), line('M26.2 16.2L28.2 18')),
  laptop: draw(shape('M22 16.8H30L28.8 23.2H20.8Z'), line('M18.6 23.2H28.8M24.9 18.6L23.8 20L24.6 21.4M27 18.6L27.6 20L26.4 21.4')),
  chart: draw('<rect x="20.8" y="15.8" width="8.6" height="8" rx=".9"/>', line('M23 21.8V20.4M25.1 21.8V18.8M27.2 21.8V17.8')),
  scales: draw(
    line('M25 14.8V24M23 24H27M21.4 16.4L28.6 15.6'),
    shape('M19.7 20L21.4 16.4L23.1 20C22.4 21.4 20.4 21.4 19.7 20Z'),
    shape('M26.9 19.2L28.6 15.6L30.3 19.2C29.6 20.6 27.6 20.6 26.9 19.2Z')
  ),
  briefcase: draw(line('M23.4 18V16.4H26.8V18'), '<rect x="20.6" y="18" width="9" height="6.2" rx="1"/>', line('M20.6 20.8H29.6')),
  wrench: shape(
    'M21.2 23.2L25.2 18.6C24.4 16.4 25.8 14.4 28 14.6L26.9 16.6L28.4 17.8L30.2 16.4C30.6 18.6 28.8 20.4 26.8 19.9L22.8 24.6C21.6 25 20.6 24.2 21.2 23.2Z'
  ),
  palette: draw(
    shape('M25.2 15.6C28.4 15.4 30 17.8 29.4 20C28.8 21.8 26.8 20.6 26.2 21.8C25.6 23 26.4 24 24.8 24C22 24 20.6 22 20.8 19.8C21 17.4 23 15.8 25.2 15.6Z'),
    dot(23.3, 19.4),
    dot(25.2, 17.8),
    dot(27.4, 18.6)
  ),
  flask: draw(shape('M24 15.4V18.4L21 23C20.6 23.9 21 24.6 21.9 24.6H28.5C29.4 24.6 29.8 23.9 29.4 23L26.4 18.4V15.4'), line('M23.2 15.2H27.2M22.6 21.6H27.8')),
  book: draw(
    shape('M25 17.4C23.6 16.2 21.8 16 20 16.4V23.4C21.8 23 23.6 23.2 25 24.4C26.4 23.2 28.2 23 30 23.4V16.4C28.2 16 26.4 16.2 25 17.4Z'),
    line('M25 17.4V24.4')
  ),
  megaphone: draw(shape('M22.4 19.2L28.4 15V24L22.4 21.6H21V19.2Z'), line('M23.6 22.2L24.2 24.8M30.2 18.4V20.6')),
  coin: draw(ring(25.4, 19.8, 3.7), line('M26.7 18.5C25.8 17.6 24.1 18 24.1 19C24.1 20.2 26.7 19.5 26.7 20.7C26.7 21.7 25 22 24 21.1')),
  globe: draw(ring(25.4, 19.8, 3.8), '<ellipse fill="none" cx="25.4" cy="19.8" rx="1.6" ry="3.8"/>', line('M21.6 19.8H29.2')),
  shield: draw(shape('M25.4 15.2L29.2 16.6V19.6C29.2 22 27.8 23.6 25.4 24.8C23 23.6 21.6 22 21.6 19.6V16.6Z'), line('M23.7 19.8L25 21.2L27.3 18.4')),
  camera: draw(shape('M20.8 17.6H23L23.8 16.2H26.8L27.6 17.6H29.8V24H20.8Z'), ring(25.3, 20.7, 1.8)),
  plant: draw(
    line('M25.2 20.8V17.8'),
    shape('M25.2 18.6C22.6 18.8 21.6 17 21.8 15.2C24 15 25.2 16.4 25.2 18.6Z'),
    shape('M25.2 17.8C25 15.6 26.6 14.2 28.8 14.4C28.8 16.6 27.4 17.8 25.2 17.8Z'),
    shape('M22.4 20.8H28L27.2 24.8H23.2Z')
  ),
  pot: draw(
    line('M19.4 19H21M29.8 19H31.4M25.4 15.4V14.6'),
    shape('M21 17.6H29.8V22.4C29.8 23.6 29 24.4 27.8 24.4H23C21.8 24.4 21 23.6 21 22.4Z'),
    shape('M20.6 17.6C21.6 14.8 29.2 14.8 30.2 17.6Z')
  ),
  speech: draw(
    shape(
      'M21.2 15.6H29C29.7 15.6 30.1 16 30.1 16.7V20.7C30.1 21.4 29.7 21.8 29 21.8H25.4L22.8 24.2V21.8H21.2C20.5 21.8 20.1 21.4 20.1 20.7V16.7C20.1 16 20.5 15.6 21.2 15.6Z'
    ),
    dot(22.9, 18.7, 0.7),
    dot(25.1, 18.7, 0.7),
    dot(27.3, 18.7, 0.7)
  ),
  database: draw(
    shape('M21.6 17V22.8C21.6 25 29.2 25 29.2 22.8V17'),
    '<ellipse cx="25.4" cy="17" rx="3.8" ry="1.6"/>',
    line('M21.6 20C21.6 22 29.2 22 29.2 20')
  ),
  clock: draw(ring(25.4, 19.8, 3.8), line('M25.4 17.6V19.9L27 20.9')),
  note: draw(line('M24 22.6V16.4L29 15.2V21.2'), dot(22.7, 22.8, 1.5), dot(27.7, 21.6, 1.5)),
  heart: shape('M25.4 24C22.6 22 21 20.4 21 18.4C21 15.8 24.4 15.2 25.4 17.6C26.4 15.2 29.8 15.8 29.8 18.4C29.8 20.4 28.2 22 25.4 24Z')
};
/** Below this size the avatar shows the head only, with thicker lines and no prop. */
const BUST_BELOW = 24;

export const partOf = <Id extends string>(parts: Record<Id, string>, id: string): string => parts[id as Id] ?? '';

/** Smaller penguins get heavier lines, so they stay visible. */
function strokeWidthAt(size: number): number {
  if (size < BUST_BELOW) {
    return 1.8;
  }

  return size < 34 ? 1.65 : 1.45;
}

/** The viewBox and inner markup of one penguin at a size. A bust has a rim in the member's color in place of the body it crops. */
export function penguinSvg(color: string, look: AvatarLook, size: number): { viewBox: string; markup: string } {
  const worn = normalizeLook(look);
  const isBust = size < BUST_BELOW;
  const prop = isBust ? '' : partOf(PROPS, worn.prop);
  const penguin = draw(
    shape(BODY),
    isBust ? '' : line('M8.8 26.2H23.2'),
    partOf(OUTFITS, worn.outfit),
    isBust ? '' : line(WING),
    '<path fill="var(--primary)" stroke="none" d="M22.5 8.8L27.4 10.2L22.5 11.7Z"/>',
    dot(19.2, 9.3, 1.25),
    partOf(EYEWEAR, worn.eyewear),
    partOf(HEADWEAR, worn.headwear)
  );
  // With something to hold, the penguin steps back so the prop does not cover its clothes.
  const figure = prop ? `<g transform="translate(-1.8 0)">${penguin}</g><g transform="translate(.5 -.9)">${prop}</g>` : penguin;
  const rim = isBust ? `<circle fill="none" stroke="${color}" stroke-width="1.3" cx="17.85" cy="8.65" r="9.5"/>` : '';

  return {
    viewBox: isBust ? '7.6 -1.6 20.5 20.5' : '1.6 -2.9 32 32',
    markup: `<g fill="var(--background)" stroke="var(--foreground)" stroke-width="${strokeWidthAt(size)}" stroke-linecap="round" stroke-linejoin="round">${figure}</g>${rim}`
  };
}
