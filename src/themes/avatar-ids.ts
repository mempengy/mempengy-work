/** The dress an expert can wear. The ids are saved on a hat (`Hat.avatar`), so every theme draws each of them and none is renamed. */
export const HEADWEAR_IDS = ['none', 'hard-hat', 'grad-cap', 'beret', 'headset', 'glasses'] as const;
export const OUTFIT_IDS = ['none', 'lab-coat', 'suit-tie', 'hi-vis', 'apron', 'scarf'] as const;
export type HeadwearId = (typeof HEADWEAR_IDS)[number];
export type OutfitId = (typeof OUTFIT_IDS)[number];
