import { Cloud, LogOut, Plus, RefreshCw } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { api } from '@/api';
import { notice } from '@/state';
import { places, placeStatus } from '../../state/library';
import { guarded } from '../../state/notice';
import type { Place } from '../../../../shared/places';
import { copy } from '../../../../themes/active';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { ConnectCloudDialog } from '../sidebar/PlacePicker';
import { Card } from './shared';

/** Manages remote cloud connections inside Settings → Clouds. */
export function CloudsSettings() {
  const [connecting, setConnecting] = useState(false);
  const hosts = places.value;
  const words = copy.sidebar.footer;

  const remove = async (place: Place) => {
    try {
      await api.places.remove(place.id);
    } catch {
      notice.value = words.cloudDisconnectFailed;
    }
  };

  return (
    <div class="grid min-w-0 gap-4">
      {hosts.length === 0 ? (
        <div class="flex flex-col items-center gap-3 rounded-xl border bg-card px-6 py-10 text-center">
          <div class="grid size-11 place-items-center rounded-xl border bg-sidebar text-primary">
            <Cloud size={20} />
          </div>
          <div class="space-y-1">
            <div class="text-sm font-medium">{words.connectedClouds}</div>
            <p class="max-w-sm text-xs text-muted-foreground">{words.connectHint}</p>
          </div>
          <Button size="sm" onClick={() => setConnecting(true)}>
            <Plus size={14} />
            {words.connectCloud}
          </Button>
        </div>
      ) : (
        <>
          <div class="flex items-center justify-between gap-2">
            <h4 class="px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{words.connectedClouds}</h4>
            <Button size="sm" variant="outline" onClick={() => setConnecting(true)}>
              <Plus size={14} />
              {words.connectAnotherCloud}
            </Button>
          </div>
          <div class="grid min-w-0 gap-2">
            {hosts.map((place) => {
              const isExpired = placeStatus.value[place.id] === 'sign-in-required';
              const hasLiveBrowser = place.capabilities.includes('livestreamBrowser');

              return (
                <Card
                  key={place.id}
                  avatar={<Cloud size={15} />}
                  title={place.name}
                  on={!isExpired}
                  status={
                    <span class="flex flex-wrap items-center gap-1.5">
                      <span class="truncate">{place.url}</span>
                      <Badge variant={isExpired ? 'warning' : 'muted'}>{isExpired ? words.signInRequired : words.connected}</Badge>
                      {hasLiveBrowser && <Badge variant="muted">{words.cloudCapabilityLiveBrowser}</Badge>}
                    </span>
                  }
                  actions={
                    isExpired ? (
                      <Button size="sm" onClick={() => void guarded(api.places.connect(place.id))}>
                        <RefreshCw size={13} />
                        {words.reconnect}
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" class="text-danger hover:bg-danger/10 hover:text-danger" onClick={() => void remove(place)}>
                        <LogOut size={13} />
                        {words.disconnectCloud}
                      </Button>
                    )
                  }
                />
              );
            })}
          </div>
        </>
      )}
      <ConnectCloudDialog open={connecting} setOpen={setConnecting} />
    </div>
  );
}
