/** A remote identifier carries its place, so equal server-side IDs cannot collide with each other or local IDs. */
export interface PlaceId {
  placeId: string;
  id: string;
}

const PREFIX = 'pengy-place:';

export function encodePlaceId(value: PlaceId): string {
  return `${PREFIX}${encodeURIComponent(value.placeId)}:${encodeURIComponent(value.id)}`;
}

export function decodePlaceId(value: string): PlaceId | null {
  if (!value.startsWith(PREFIX)) {
    return null;
  }

  const body = value.slice(PREFIX.length);
  const separator = body.indexOf(':');
  if (separator < 1 || separator === body.length - 1 || body.indexOf(':', separator + 1) !== -1) {
    return null;
  }

  try {
    const placeId = decodeURIComponent(body.slice(0, separator));
    const id = decodeURIComponent(body.slice(separator + 1));
    if (!placeId || !id || encodePlaceId({ placeId, id }) !== value) {
      return null;
    }

    return { placeId, id };
  } catch {
    return null;
  }
}

/** The cloud an identifier belongs to, or null for this computer. The one way the rest of the app reads an identifier's host. */
export function placeOf(id: string | null | undefined): string | null {
  return decodePlaceId(id ?? '')?.placeId ?? null;
}

/** Give a new entity the same host as its owner. */
export function scopeIdForOwner(ownerId: string, id: string) {
  const owner = decodePlaceId(ownerId);

  return owner ? encodePlaceId({ placeId: owner.placeId, id }) : id;
}
