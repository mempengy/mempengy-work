import type { Place } from '@mempengy/shared/places';

/**
 * Whether a person may lend their own provider key (bring your own key) to a cloud. Only a cloud that advertises `byok` allows it;
 * a cloud that is not known yet, or whose capabilities have not arrived, does not, so the option never flashes and then goes away.
 * The Desktop's own host (no place) has no key to lend to itself.
 */
export function canLendKeyTo(placeList: readonly Place[], placeId: string | null): boolean {
  if (!placeId) {
    return false;
  }

  return placeList.find((place) => place.id === placeId)?.capabilities?.includes('byok') ?? false;
}
