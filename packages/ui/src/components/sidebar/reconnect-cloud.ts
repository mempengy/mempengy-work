import { api } from '@/api';
import { notice } from '@/state';
import type { Place } from '@mempengy/shared/places';
import { describeConnectError } from './connect-cloud-error';

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Signs in to a saved cloud again. A failure says what happened and what to do, not the network error's own words. */
export async function reconnectCloud(place: Place): Promise<void> {
  try {
    await api.places.connect(place.id);
  } catch (error) {
    const { title, body } = describeConnectError(error, hostOf(place.url));
    notice.value = { title, body };
  }
}
