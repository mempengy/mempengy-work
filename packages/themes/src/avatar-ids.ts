/** The dress an expert can wear. The ids are saved on a hat (`Hat.avatar`), so every theme draws each of them and none is renamed. */
export const HEADWEAR_IDS = [
  'none',
  'hard-hat',
  'grad-cap',
  'beret',
  'headset',
  'glasses',
  'chef-hat',
  'medic-cap',
  'fedora',
  'cap',
  'sun-hat',
  'beanie',
  'crown',
  'wizard-hat'
] as const;
export const EYEWEAR_IDS = ['none', 'glasses', 'shades', 'goggles', 'monocle'] as const;
export const OUTFIT_IDS = [
  'none',
  'lab-coat',
  'suit-tie',
  'hi-vis',
  'apron',
  'scarf',
  'bow-tie',
  'stethoscope',
  'hoodie',
  'overalls',
  'gown',
  'tool-belt',
  'badge',
  'medal',
  'turtleneck'
] as const;
export const PROP_IDS = [
  'none',
  'magnifier',
  'clipboard',
  'pencil',
  'laptop',
  'chart',
  'scales',
  'briefcase',
  'wrench',
  'palette',
  'flask',
  'book',
  'megaphone',
  'coin',
  'globe',
  'shield',
  'camera',
  'plant',
  'pot',
  'speech',
  'database',
  'clock',
  'note',
  'heart'
] as const;
export type HeadwearId = (typeof HEADWEAR_IDS)[number];
export type EyewearId = (typeof EYEWEAR_IDS)[number];
export type OutfitId = (typeof OUTFIT_IDS)[number];
export type PropId = (typeof PROP_IDS)[number];

/** What one expert wears. Looks saved before eyewear and props existed have neither. */
export interface AvatarLook {
  headwear: string;
  outfit: string;
  eyewear?: string;
  prop?: string;
}

/** Glasses were once worn as headwear: a look saved that way shows them as eyewear. */
export function normalizeLook(look: AvatarLook): Required<AvatarLook> {
  const isOldGlasses = look.headwear === 'glasses';

  return {
    headwear: isOldGlasses ? 'none' : look.headwear,
    eyewear: isOldGlasses ? 'glasses' : (look.eyewear ?? 'none'),
    outfit: look.outfit,
    prop: look.prop ?? 'none'
  };
}
