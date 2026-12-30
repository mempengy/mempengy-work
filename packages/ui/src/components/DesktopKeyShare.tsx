import { ChevronLeft, ChevronRight, KeyRound, Loader2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useSettingsScope } from '../state/settings-scope';
import { places } from '../state/library';
import { copy } from '@mempengy/themes/active';
import { Button } from './ui/button';

interface LocalProviderOption {
  id: string;
  label: string;
}

type ShareView = 'idle' | 'pick' | 'confirm';
type Direction = 'next' | 'prev';

const VIEW_ORDER: Record<ShareView, number> = { idle: 0, pick: 1, confirm: 2 };

function IdleRow({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] outline-none transition-colors hover:bg-accent"
    >
      <KeyRound size={13} className="shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{copy.model.useDesktopKey}</span>
      <ChevronRight size={13} className="shrink-0 text-muted-foreground" />
    </button>
  );
}

function ProviderListView({
  providers,
  sharedIds,
  onBack,
  onPick
}: {
  providers: LocalProviderOption[];
  sharedIds: ReadonlySet<string>;
  onBack: () => void;
  onPick: (provider: LocalProviderOption) => void;
}) {
  return (
    <div className="space-y-0.5 py-0.5">
      <div className="flex items-center gap-1 px-1 pb-1">
        <button
          type="button"
          onClick={onBack}
          aria-label={copy.common.back}
          className="grid size-6 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <ChevronLeft size={14} />
        </button>
        <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.model.chooseDesktopKey}</span>
      </div>
      {providers.map((provider) => {
        const isShared = sharedIds.has(`desktop-${provider.id}`);

        return (
          <button
            key={provider.id}
            type="button"
            disabled={isShared}
            onClick={() => onPick(provider)}
            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] outline-none transition-colors hover:bg-accent disabled:opacity-70"
          >
            <span className="min-w-0 flex-1 truncate">{provider.label}</span>
            {isShared ? (
              <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-success">
                <span className="size-1.5 rounded-full bg-success" />
                {copy.model.desktopKeySharedLabel}
              </span>
            ) : (
              <ChevronRight size={13} className="shrink-0 text-muted-foreground" />
            )}
          </button>
        );
      })}
    </div>
  );
}

function ConfirmShareView({
  provider,
  hostName,
  isHttp,
  isSharing,
  onCancel,
  onConfirm
}: {
  provider: LocalProviderOption;
  hostName: string;
  isHttp: boolean;
  isSharing: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="space-y-2.5 px-2 py-2 text-xs">
      <p className="leading-relaxed text-muted-foreground">
        {copy.model.desktopKeyShareConfirm(provider.label, hostName)}
        {isHttp && <span className="mt-1 block text-warning">{copy.model.httpKeySharing}</span>}
      </p>
      <div className="flex items-center justify-end gap-1.5">
        <Button size="sm" variant="ghost" disabled={isSharing} onClick={onCancel}>
          {copy.common.cancel}
        </Button>
        <Button size="sm" disabled={isSharing} onClick={onConfirm}>
          {isSharing ? (
            <>
              <Loader2 size={12} className="animate-spin" />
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

/** Generic inline desktop key-sharing footer for the ModelSelect popover in cloud chats. */
export function DesktopKeyShare({ onClose: _onClose }: { onClose: () => void }) {
  const { placeId, settings, applySettings } = useSettingsScope();
  const host = places.value.find((item) => item.id === placeId);
  const [view, setView] = useState<ShareView>('idle');
  const [direction, setDirection] = useState<Direction>('next');
  const [localProviders, setLocalProviders] = useState<LocalProviderOption[]>([]);
  const [selectedProvider, setSelectedProvider] = useState<LocalProviderOption | null>(null);
  const [isSharing, setIsSharing] = useState(false);
  const innerRef = useRef<HTMLDivElement>(null);
  const [containerHeight, setContainerHeight] = useState<number | undefined>(undefined);

  const navigate = (nextView: ShareView) => {
    setDirection(VIEW_ORDER[nextView] >= VIEW_ORDER[view] ? 'next' : 'prev');
    setView(nextView);
  };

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

  useLayoutEffect(() => {
    const element = innerRef.current;
    if (!element) {
      return;
    }

    const measure = () => setContainerHeight(element.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);

    return () => observer.disconnect();
  }, [view, localProviders.length, selectedProvider]);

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
      const updated = await applySettings(api.places.shareKey(placeId, selectedProvider.id));
      if (updated) {
        navigate('idle');
        setSelectedProvider(null);
      }
    } finally {
      setIsSharing(false);
    }
  };

  let content = <IdleRow onOpen={() => navigate('pick')} />;
  if (view === 'pick') {
    content = (
      <ProviderListView
        providers={localProviders}
        sharedIds={sharedIds}
        onBack={() => navigate('idle')}
        onPick={(provider) => {
          setSelectedProvider(provider);
          navigate('confirm');
        }}
      />
    );
  } else if (view === 'confirm' && selectedProvider) {
    content = (
      <ConfirmShareView
        provider={selectedProvider}
        hostName={host.name}
        isHttp={host.url.startsWith('http:')}
        isSharing={isSharing}
        onCancel={() => {
          navigate('pick');
          setSelectedProvider(null);
        }}
        onConfirm={() => void confirmShare()}
      />
    );
  }

  const motionClass = direction === 'next' ? 'animate-[step-next_0.18s_var(--ease)_both]' : 'animate-[step-prev_0.18s_var(--ease)_both]';

  return (
    <div
      className="overflow-hidden transition-[height] duration-200 ease-out"
      style={containerHeight !== undefined ? { height: `${containerHeight}px` } : undefined}
    >
      <div ref={innerRef}>
        <div key={view} className={motionClass}>
          {content}
        </div>
      </div>
    </div>
  );
}
