import { ChevronRight, KeyRound, Loader2 } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { api, currentPlace } from '../api';
import { places } from '../state/library';
import { guarded } from '../state/notice';
import { settings } from '@/state';
import { copy } from '../../../themes/active';
import { Button } from './ui/button';

interface LocalProviderOption {
  id: string;
  label: string;
}

type ShareView = 'idle' | 'pick' | 'confirm';

/** Generic inline desktop key-sharing footer for the ModelSelect popover in cloud chats. */
export function DesktopKeyShare({ onClose: _onClose }: { onClose: () => void }) {
  const placeId = currentPlace.value;
  const host = places.value.find((item) => item.id === placeId);
  const [view, setView] = useState<ShareView>('idle');
  const [localProviders, setLocalProviders] = useState<LocalProviderOption[]>([]);
  const [selectedProvider, setSelectedProvider] = useState<LocalProviderOption | null>(null);
  const [isSharing, setIsSharing] = useState(false);

  useEffect(() => {
    let active = true;
    void api.places
      .localProviders()
      .then((list) => {
        if (active) {
          setLocalProviders(list);
        }
      })
      .catch(() => {
        if (active) {
          setLocalProviders([]);
        }
      });

    return () => {
      active = false;
    };
  }, [placeId]);

  if (!placeId || !host || localProviders.length === 0) {
    return null;
  }

  const sharedIds = new Set((settings.value?.providers ?? []).filter((provider) => provider.source === 'byok').map((provider) => provider.id));

  const confirmShare = async () => {
    if (!selectedProvider || isSharing) {
      return;
    }

    setIsSharing(true);
    try {
      const updated = await guarded(api.places.shareKey(placeId, selectedProvider.id));
      if (updated && currentPlace.peek() === placeId) {
        settings.value = { ...updated, onboarded: true };
        setView('idle');
        setSelectedProvider(null);
      }
    } finally {
      setIsSharing(false);
    }
  };

  if (view === 'confirm' && selectedProvider) {
    return (
      <div class="enter m-1 rounded-lg border bg-sidebar p-2.5 text-xs">
        <p class="leading-relaxed text-foreground">{copy.model.desktopKeyShareConfirm(selectedProvider.label, host.name)}</p>
        {host.url.startsWith('http:') && <p class="mt-1 text-warning">{copy.model.httpKeySharing}</p>}
        <div class="mt-2.5 flex items-center justify-end gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            disabled={isSharing}
            onClick={() => {
              setView('pick');
              setSelectedProvider(null);
            }}
          >
            {copy.common.cancel}
          </Button>
          <Button size="sm" disabled={isSharing} onClick={() => void confirmShare()}>
            {isSharing ? (
              <>
                <Loader2 size={12} class="animate-spin" />
                {copy.model.desktopKeySharing}
              </>
            ) : (
              copy.model.desktopKeyShareAction
            )}
          </Button>
        </div>
      </div>
    );
  }

  if (view === 'pick') {
    return (
      <div class="enter space-y-0.5 p-1 text-xs">
        <div class="flex items-center justify-between px-2 py-1">
          <span class="font-medium text-muted-foreground">{copy.model.chooseDesktopKey}</span>
          <button type="button" class="text-primary hover:underline" onClick={() => setView('idle')}>
            {copy.common.back}
          </button>
        </div>
        {localProviders.map((provider) => {
          const isShared = sharedIds.has(`desktop-${provider.id}`);

          return (
            <button
              key={provider.id}
              type="button"
              disabled={isShared}
              onClick={() => {
                setSelectedProvider(provider);
                setView('confirm');
              }}
              class="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent disabled:opacity-70"
            >
              <span class="truncate font-medium">{provider.label}</span>
              {isShared ? (
                <span class="inline-flex shrink-0 items-center gap-1 text-success">
                  <span class="size-1.5 rounded-full bg-success" />
                  {copy.model.desktopKeySharedLabel}
                </span>
              ) : (
                <span class="shrink-0 font-medium text-primary">{copy.model.desktopKeyShareLabel}</span>
              )}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setView('pick')}
      class="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs transition-colors hover:bg-accent"
    >
      <span class="grid size-6 shrink-0 place-items-center rounded-md border bg-secondary text-primary">
        <KeyRound size={12} />
      </span>
      <span class="min-w-0 flex-1">
        <span class="block font-medium text-foreground">{copy.model.useDesktopKey}</span>
        <span class="block text-[11px] text-muted-foreground">{copy.model.desktopKeySessionOnly}</span>
      </span>
      <ChevronRight size={13} class="shrink-0 text-muted-foreground" />
    </button>
  );
}
