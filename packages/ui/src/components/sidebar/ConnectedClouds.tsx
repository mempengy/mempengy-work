import { ChevronUp, Cloud, LogOut, Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { cloudCondition, places } from '../../state/library';
import { ConnectCloudDialog } from './PlacePicker';
import type { Place } from '@mempengy/shared/places';
import { api } from '@/api';
import { notice } from '@/state';
import { reconnectCloud } from './reconnect-cloud';
import { copy } from '@mempengy/themes/active';
import { Button } from '../ui/button';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu';
import { cn } from '@/lib/utils';

const DOT_CLASS = { online: 'bg-success', offline: 'bg-danger', 'sign-in-required': 'bg-warning', checking: 'bg-muted-foreground/40' } as const;
const TEXT_CLASS = { online: 'text-muted-foreground', offline: 'text-danger', 'sign-in-required': 'text-warning', checking: 'text-muted-foreground' } as const;
const CONDITION_LABEL = {
  online: copy.sidebar.footer.connected,
  offline: copy.sidebar.footer.offlineRetrying,
  'sign-in-required': copy.sidebar.footer.signInRequired,
  checking: copy.sidebar.footer.checking
} as const;

/** Shows saved cloud connections without changing the local-only sidebar. */
export function ConnectedClouds() {
  const [connecting, setConnecting] = useState(false);
  const hosts = places.value;
  const words = copy.sidebar.footer;
  const hasExpired = hosts.some((host) => cloudCondition(host.id) === 'sign-in-required');
  const hasOffline = hosts.some((host) => cloudCondition(host.id) === 'offline');
  if (hosts.length === 0) {
    return null;
  }

  const remove = async (place: Place) => {
    try {
      await api.places.remove(place.id);
    } catch {
      notice.value = words.cloudDisconnectFailed;
    }
  };

  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <button
            type="button"
            className="mb-2 flex w-full items-center gap-2 rounded-lg border bg-background px-2.5 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-accent data-[state=open]:bg-accent"
          >
            <Cloud size={14} className="shrink-0 text-primary" />
            <span className="min-w-0 flex-1 truncate">{words.connectedCount(hosts.length)}</span>
            {hasOffline && <span className="size-2 shrink-0 rounded-full bg-danger" title={words.offline} />}
            {!hasOffline && hasExpired && <span className="size-2 shrink-0 rounded-full bg-warning" title={words.signInRequired} />}
            <ChevronUp size={13} className="shrink-0 text-muted-foreground" />
          </button>
        </MenuTrigger>
        <MenuContent side="top" align="start" className="w-64">
          <MenuLabel>{words.connectedClouds}</MenuLabel>
          <div className="space-y-0.5">
            {hosts.map((place) => {
              const condition = cloudCondition(place.id);
              const isExpired = condition === 'sign-in-required';

              return (
                <div key={place.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-accent/70">
                  <span className={cn('size-2 shrink-0 rounded-full', DOT_CLASS[condition])} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground">{place.name}</div>
                    <div className={cn('truncate text-[11px]', TEXT_CLASS[condition])}>{CONDITION_LABEL[condition]}</div>
                  </div>
                  {isExpired ? (
                    <Button size="xs" className="shrink-0 px-2 py-1 font-medium" onClick={() => void reconnectCloud(place)}>
                      <RefreshCw size={11} />
                      {words.reconnect}
                    </Button>
                  ) : (
                    <Button
                      size="xs"
                      variant="ghost"
                      className="shrink-0 px-1.5 py-1 text-danger hover:bg-danger/10 hover:text-danger"
                      onClick={() => void remove(place)}
                    >
                      <LogOut size={11} />
                      {words.disconnectCloud}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
          <MenuSeparator />
          <MenuItem onSelect={() => setConnecting(true)}>
            <Plus size={14} className="text-primary" />
            {words.connectAnotherCloud}
          </MenuItem>
        </MenuContent>
      </Menu>
      <ConnectCloudDialog open={connecting} setOpen={setConnecting} />
    </>
  );
}
