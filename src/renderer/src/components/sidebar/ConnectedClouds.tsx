import { useEffect, useState } from 'preact/hooks';
import { Cloud, LogOut } from 'lucide-preact';
import type { Place } from '../../../../shared/places';
import { api } from '@/api';
import { notice } from '@/state';
import { copy } from '../../../../themes/active';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ui/menu';

/** Shows saved cloud connections without changing the local-only sidebar. */
export function ConnectedClouds() {
  const [places, setPlaces] = useState<Place[]>([]);
  const refresh = () =>
    void api.places
      .list()
      .then(setPlaces)
      .catch(() => undefined);

  useEffect(() => {
    refresh();

    return window.pengy?.on('places:changed', refresh);
  }, []);

  if (places.length === 0) {
    return null;
  }

  const remove = async (place: Place) => {
    try {
      await api.places.remove(place.id);
      refresh();
    } catch {
      notice.value = copy.sidebar.footer.cloudDisconnectFailed;
    }
  };

  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent data-[state=open]:bg-accent"
        >
          <Cloud size={14} />
          {copy.sidebar.footer.connectedClouds(places.length)}
        </button>
      </MenuTrigger>
      <MenuContent side="top" align="start" class="w-64">
        {places.map((place) => (
          <div key={place.id}>
            <div class="truncate px-2 py-1 text-xs font-medium">{place.name}</div>
            <MenuItem onSelect={() => void remove(place)}>
              <LogOut size={14} />
              {copy.sidebar.footer.disconnectCloud}
            </MenuItem>
            <MenuSeparator />
          </div>
        ))}
      </MenuContent>
    </Menu>
  );
}
