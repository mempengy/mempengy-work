import { FIELDS, FIELD_IDS } from '../../../shared/huddle/looks';
import { normalizeLook, type AvatarLook } from '../../avatar-ids';

/** A source of random numbers from 0 to 1, so tests can give a fixed one. */
export type Random = () => number;
const pick = <Item>(items: readonly Item[], random: Random): Item => items[Math.floor(random() * items.length)];

/** Headwear that sits loose enough to fly off. */
const isLooseHat = (headwear: string) => !['none', 'headset', 'glasses'].includes(headwear);
const DRESSED_FIELDS = FIELD_IDS.map((field) => FIELDS[field])
  .map((field) => ({ ...field, headwear: field.headwear.filter(isLooseHat) }))
  .filter((field) => field.headwear.length > 0);

/** A costume of some job, always with a hat that can fly. */
export function randomCostume(random: Random): Required<AvatarLook> {
  const field = pick(DRESSED_FIELDS, random);

  return normalizeLook({
    headwear: pick(field.headwear, random),
    eyewear: pick(field.eyewear, random),
    outfit: pick(field.outfit, random),
    prop: pick([...field.prop, 'none'], random)
  });
}
