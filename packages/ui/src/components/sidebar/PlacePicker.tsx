import { Check, ChevronDown, CircleAlert, Cloud, Loader2, Monitor, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/api';
import { settingsOpen, settingsTab } from '@/state';
import { cloudCondition, places, placeFilter } from '../../state/library';
import type { CloudCondition } from '../../state/place-status';
import { switchPlace } from '../../state/navigation';
import { reconnectCloud } from './reconnect-cloud';
import { copy } from '@mempengy/themes/active';
import { Command, CommandInput, CommandItem, CommandList, CommandEmpty } from '../ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Modal } from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Button } from '../ui/button';
import { ConnectCloudErrorCallout, describeConnectError, type ConnectErrorInfo } from './connect-cloud-error';
import { cn } from '@/lib/utils';

export function placeLabel(id: string | null) {
  return places.value.find((host) => host.id === id)?.name ?? copy.sidebar.footer.computer;
}

export function normalizeCloudUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }

  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

const SUBTITLE_TONE: Record<CloudCondition, string> = {
  online: 'text-muted-foreground',
  checking: 'text-muted-foreground',
  offline: 'text-danger',
  'sign-in-required': 'text-warning'
};

function placeSubtitle(isLocalSelected: boolean, condition: CloudCondition): string {
  const words = copy.sidebar.footer;
  if (isLocalSelected) {
    return words.localWorkspaceSub;
  }

  const subtitles: Record<CloudCondition, string> = {
    online: words.connectedCloudSub,
    checking: words.checking,
    offline: words.offline,
    'sign-in-required': words.signInRequired
  };

  return subtitles[condition];
}

function PlaceTrigger({
  header,
  managing,
  isLocalSelected,
  condition,
  activeLabel,
  className,
  ...triggerProps
}: {
  header?: boolean;
  managing?: boolean;
  isLocalSelected: boolean;
  condition: CloudCondition;
  activeLabel: string;
  className?: string;
  [key: string]: unknown;
}) {
  const words = copy.sidebar.footer;

  if (header) {
    return (
      <button
        type="button"
        {...triggerProps}
        className={cn(
          'flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/70 data-[state=open]:bg-accent',
          className
        )}
      >
        <div className="grid size-7 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
          {isLocalSelected ? <Monitor size={15} /> : <Cloud size={15} />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold leading-tight text-foreground">{activeLabel}</div>
          <div className={cn('truncate text-[11px] leading-tight', isLocalSelected ? 'text-muted-foreground' : SUBTITLE_TONE[condition])}>
            {placeSubtitle(isLocalSelected, condition)}
          </div>
        </div>
        <ChevronDown size={13} className="shrink-0 text-muted-foreground" />
      </button>
    );
  }

  return (
    <Button
      variant="outline"
      size="sm"
      {...triggerProps}
      className={cn(
        'h-8 max-w-full justify-start gap-2 rounded-md border bg-card px-2.5 text-xs font-medium text-foreground shadow-none hover:bg-accent',
        !managing && 'w-full',
        className
      )}
    >
      {isLocalSelected ? <Monitor size={14} className="shrink-0 text-primary" /> : <Cloud size={14} className="shrink-0 text-primary" />}
      <span className="min-w-0 flex-1 truncate text-left">{activeLabel}</span>
      {!managing && !isLocalSelected && condition === 'sign-in-required' && (
        <span className="size-2 shrink-0 rounded-full bg-warning" title={words.signInRequired} />
      )}
      {!managing && !isLocalSelected && condition === 'offline' && <span className="size-2 shrink-0 rounded-full bg-danger" title={words.offline} />}
      <ChevronDown size={12} className="shrink-0 text-muted-foreground" />
    </Button>
  );
}

function PlaceOptionRow({
  id,
  name,
  isSelected,
  condition,
  managing,
  onSelect,
  onReconnect
}: {
  id: string;
  name: string;
  isSelected: boolean;
  condition: CloudCondition | null;
  managing?: boolean;
  onSelect: () => void;
  onReconnect: () => void;
}) {
  const words = copy.sidebar.footer;
  const showReconnect = condition === 'sign-in-required' && !managing;
  const showHealthyDot = condition === 'online' && !isSelected;
  const showOfflineDot = condition === 'offline';

  return (
    <CommandItem value={`${name} ${id}`} onSelect={onSelect}>
      {id === '' ? <Monitor size={13} className="shrink-0 text-muted-foreground" /> : <Cloud size={13} className="shrink-0 text-muted-foreground" />}
      <div className="min-w-0 flex-1">
        <div className="truncate">{name}</div>
        {condition === 'sign-in-required' && <div className="truncate text-[11px] text-warning">{words.signInRequired}</div>}
        {condition === 'offline' && <div className="truncate text-[11px] text-danger">{words.offline}</div>}
      </div>
      {showReconnect ? (
        <Button
          size="xs"
          className="h-6 shrink-0 px-2 text-[11px] font-medium"
          onClick={(event) => {
            event.stopPropagation();
            onReconnect();
          }}
        >
          {words.reconnect}
        </Button>
      ) : (
        <>
          {showHealthyDot && <span className="size-1.5 shrink-0 rounded-full bg-success" />}
          {showOfflineDot && <span className="size-1.5 shrink-0 rounded-full bg-danger" />}
          {isSelected && <Check size={14} className="shrink-0 text-primary" />}
        </>
      )}
    </CommandItem>
  );
}

export function PlacePicker({
  managing,
  header,
  selected,
  onPick,
  className: cls
}: {
  managing?: boolean;
  header?: boolean;
  selected: string | null;
  onPick: (id: string | null) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const hosts = places.value;
  const words = copy.sidebar.footer;
  if (!hosts.length) {
    return null;
  }

  const options = [{ id: '', name: words.computer }, ...hosts];
  const current = selected ?? '';
  const currentCondition: CloudCondition = current ? cloudCondition(current) : 'online';
  const activeLabel = managing ? words.managing(placeLabel(selected)) : (options.find((item) => item.id === current)?.name ?? words.computer);
  const isLocalSelected = !current;
  const showSearch = options.length >= 6;

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <PlaceTrigger
            header={header}
            managing={managing}
            isLocalSelected={isLocalSelected}
            condition={currentCondition}
            activeLabel={activeLabel}
            className={cls}
          />
        </PopoverTrigger>
        <PopoverContent align={managing ? 'end' : 'start'} className="w-64 p-1">
          <Command>
            {showSearch && <CommandInput placeholder={words.searchPlaces} />}
            <CommandList className="max-h-64">
              <CommandEmpty>{words.noPlaces}</CommandEmpty>
              {options.map(({ id, name }) => (
                <PlaceOptionRow
                  key={id}
                  id={id}
                  name={name}
                  isSelected={current === id}
                  condition={id ? cloudCondition(id) : null}
                  managing={managing}
                  onSelect={() => {
                    onPick(id || null);
                    setOpen(false);
                  }}
                  onReconnect={() => {
                    setOpen(false);
                    const place = hosts.find((host) => host.id === id);
                    if (place) {
                      void reconnectCloud(place);
                    }
                  }}
                />
              ))}
            </CommandList>
          </Command>
          {!managing && (
            <div className="mt-1 flex items-center gap-1 border-t pt-1">
              <Button
                variant="ghost"
                size="sm"
                className="min-w-0 flex-1 justify-start px-2 text-xs font-medium text-foreground"
                onClick={() => {
                  setOpen(false);
                  setConnecting(true);
                }}
              >
                <Plus size={14} className="shrink-0 text-primary" />
                <span className="truncate">{words.connectAnotherCloud}</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setOpen(false);
                  settingsTab.value = 'clouds';
                  settingsOpen.value = true;
                }}
              >
                {words.manageClouds}
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
      <ConnectCloudDialog open={connecting} setOpen={setConnecting} />
    </>
  );
}

export function ConnectCloud({ className: cls }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const words = copy.sidebar.footer;
  const label = places.value.length > 0 ? words.connectAnotherCloud : words.connectCloud;

  return (
    <>
      <Button variant="outline" size="sm" className={cn('w-full justify-start gap-2 bg-card text-xs font-medium', cls)} onClick={() => setOpen(true)}>
        <Plus size={14} className="shrink-0 text-primary" />
        <span className="truncate">{label}</span>
      </Button>
      <ConnectCloudDialog open={open} setOpen={setOpen} />
    </>
  );
}

type ConnectPhase = 'idle' | 'waiting' | 'error';

export function ConnectCloudDialog({ open, setOpen }: { open: boolean; setOpen: (open: boolean) => void }) {
  const [url, setUrl] = useState('');
  const [phase, setPhase] = useState<ConnectPhase>('idle');
  const [connectError, setConnectError] = useState<ConnectErrorInfo | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const words = copy.sidebar.footer;

  useEffect(() => {
    if (!open) {
      setUrl('');
      setPhase('idle');
      setConnectError(null);
      setIsSubmitting(false);
    }
  }, [open]);

  const normalizedUrl = normalizeCloudUrl(url);
  const parsedHost = (() => {
    try {
      return new URL(normalizedUrl).host;
    } catch {
      return url.trim();
    }
  })();

  const startConnect = async () => {
    const targetUrl = normalizeCloudUrl(url);
    if (!targetUrl || isSubmitting) {
      return;
    }

    setIsSubmitting(true);
    setConnectError(null);
    setPhase('waiting');
    try {
      await api.places.connect(undefined, targetUrl);
      setOpen(false);
    } catch (error) {
      setConnectError(describeConnectError(error, parsedHost));
      setPhase('error');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={setOpen}
      title={phase === 'waiting' ? words.waitingForBrowser : words.connectCloudTitle}
      description={phase === 'waiting' ? words.waitingForBrowserHint(parsedHost) : words.connectHint}
      footer={
        phase === 'waiting' ? (
          <>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              {copy.common.cancel}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="ml-auto"
              onClick={() => void api.places.connect(undefined, normalizedUrl).catch(() => undefined)}
            >
              {words.reopenBrowser}
            </Button>
          </>
        ) : (
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              {copy.common.cancel}
            </Button>
            <Button type="submit" form="connect-cloud-form" disabled={isSubmitting || !url.trim()}>
              {isSubmitting ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  {words.connectingCloud}
                </>
              ) : phase === 'error' ? (
                words.connectRetry
              ) : (
                words.connectContinue
              )}
            </Button>
          </div>
        )
      }
    >
      {phase === 'waiting' ? (
        <div className="enter flex flex-col items-center gap-3 py-4 text-center">
          <div className="grid size-12 place-items-center rounded-full border bg-secondary text-primary">
            <Loader2 size={20} className="animate-spin" />
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-center gap-2 text-[13px] font-medium">
              <span className="size-2 rounded-full bg-primary" />
              {words.waitingForBrowser}
            </div>
            <p className="text-xs text-muted-foreground">{words.waitingForBrowserHint(parsedHost)}</p>
          </div>
        </div>
      ) : (
        <form
          id="connect-cloud-form"
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void startConnect();
          }}
        >
          <Label>{words.cloudAddressLabel}</Label>
          <Input
            autoFocus
            type="text"
            inputMode="url"
            required
            value={url}
            className={cn(phase === 'error' && 'border-danger/60 focus-visible:ring-danger')}
            placeholder={words.cloudAddress}
            onChange={(event) => {
              setUrl(event.currentTarget.value);
              if (phase === 'error') {
                setPhase('idle');
                setConnectError(null);
              }
            }}
          />
          {phase === 'error' && connectError ? (
            <ConnectCloudErrorCallout error={connectError} />
          ) : (
            <p className="text-xs text-muted-foreground">{words.cloudAddressHint}</p>
          )}
        </form>
      )}
    </Modal>
  );
}

export function PlaceSwitch() {
  const words = copy.sidebar.footer;
  const hosts = places.value;
  if (!hosts.length) {
    return null;
  }

  const activeHost = placeFilter.value ? hosts.find(({ id }) => id === placeFilter.value) : null;
  const activeCondition = activeHost ? cloudCondition(activeHost.id) : 'online';
  const isActiveExpired = activeCondition === 'sign-in-required';

  return (
    <div className="mb-2 px-2">
      <PlacePicker header selected={placeFilter.value} onPick={(id) => void switchPlace(id)} />
      {activeCondition === 'offline' && activeHost && (
        <div role="status" className="enter mt-1.5 flex items-start gap-2 rounded-md border border-danger/30 bg-danger/[0.07] px-2.5 py-1.5 text-xs">
          <CircleAlert size={13} className="mt-0.5 shrink-0 text-danger" />
          <span className="min-w-0 flex-1 leading-snug text-muted-foreground">{words.offlineBanner(activeHost.name)}</span>
        </div>
      )}
      {isActiveExpired && activeHost && (
        <div className="enter mt-1.5 flex items-center gap-2 rounded-md border border-warning/35 bg-warning/10 px-2.5 py-1.5 text-xs">
          <CircleAlert size={13} className="shrink-0 text-warning" />
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{words.signInRequired}</span>
          <button type="button" className="shrink-0 font-medium text-primary hover:underline" onClick={() => void reconnectCloud(activeHost)}>
            {words.reconnect}
          </button>
        </div>
      )}
    </div>
  );
}
