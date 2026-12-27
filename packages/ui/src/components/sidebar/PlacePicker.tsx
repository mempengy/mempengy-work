import { Check, ChevronDown, CircleAlert, Cloud, Loader2, Monitor, Plus } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { api } from '@/api';
import { settingsOpen, settingsTab } from '@/state';
import { places, placeFilter, placeStatus } from '../../state/library';
import { switchPlace } from '../../state/navigation';
import { guarded } from '../../state/notice';
import { copy } from '@mempengy/themes/active';
import { Command, CommandInput, CommandItem, CommandList, CommandEmpty } from '../ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Modal } from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Button } from '../ui/button';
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

function placeSubtitle(isLocalSelected: boolean, isCurrentExpired: boolean): string {
  const words = copy.sidebar.footer;
  if (isLocalSelected) {
    return words.localWorkspaceSub;
  }

  return isCurrentExpired ? words.signInRequired : words.connectedCloudSub;
}

function PlaceTrigger({
  header,
  managing,
  isLocalSelected,
  isCurrentExpired,
  activeLabel,
  class: cls,
  className,
  ...triggerProps
}: {
  header?: boolean;
  managing?: boolean;
  isLocalSelected: boolean;
  isCurrentExpired: boolean;
  activeLabel: string;
  class?: string;
  className?: string;
  [key: string]: unknown;
}) {
  const words = copy.sidebar.footer;

  if (header) {
    return (
      <button
        type="button"
        {...triggerProps}
        class={cn(
          'flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/70 data-[state=open]:bg-accent',
          cls,
          className
        )}
      >
        <div class="grid size-7 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
          {isLocalSelected ? <Monitor size={15} /> : <Cloud size={15} />}
        </div>
        <div class="min-w-0 flex-1">
          <div class="truncate text-[13px] font-semibold leading-tight text-foreground">{activeLabel}</div>
          <div class={cn('truncate text-[11px] leading-tight', isCurrentExpired ? 'text-warning' : 'text-muted-foreground')}>
            {placeSubtitle(isLocalSelected, isCurrentExpired)}
          </div>
        </div>
        <ChevronDown size={13} class="shrink-0 text-muted-foreground" />
      </button>
    );
  }

  return (
    <Button
      variant="outline"
      size="sm"
      {...triggerProps}
      class={cn(
        'h-8 max-w-full justify-start gap-2 rounded-md border bg-card px-2.5 text-xs font-medium text-foreground shadow-none hover:bg-accent',
        !managing && 'w-full',
        cls,
        className
      )}
    >
      {isLocalSelected ? <Monitor size={14} class="shrink-0 text-primary" /> : <Cloud size={14} class="shrink-0 text-primary" />}
      <span class="min-w-0 flex-1 truncate text-left">{activeLabel}</span>
      {!managing && isCurrentExpired && <span class="size-2 shrink-0 rounded-full bg-warning" title={words.signInRequired} />}
      <ChevronDown size={12} class="shrink-0 text-muted-foreground" />
    </Button>
  );
}

function PlaceOptionRow({
  id,
  name,
  isSelected,
  isExpired,
  managing,
  onSelect,
  onReconnect
}: {
  id: string;
  name: string;
  isSelected: boolean;
  isExpired: boolean;
  managing?: boolean;
  onSelect: () => void;
  onReconnect: () => void;
}) {
  const words = copy.sidebar.footer;
  const showReconnect = isExpired && !managing;
  const showHealthyDot = !isExpired && id !== '' && !isSelected;

  return (
    <CommandItem value={`${name} ${id}`} onSelect={onSelect}>
      {id === '' ? <Monitor size={13} class="shrink-0 text-muted-foreground" /> : <Cloud size={13} class="shrink-0 text-muted-foreground" />}
      <div class="min-w-0 flex-1">
        <div class="truncate">{name}</div>
        {isExpired && <div class="truncate text-[11px] text-warning">{words.signInRequired}</div>}
      </div>
      {showReconnect ? (
        <Button
          size="xs"
          class="h-6 shrink-0 px-2 text-[11px] font-medium"
          onClick={(event) => {
            event.stopPropagation();
            onReconnect();
          }}
        >
          {words.reconnect}
        </Button>
      ) : (
        <>
          {showHealthyDot && <span class="size-1.5 shrink-0 rounded-full bg-success" />}
          {isSelected && <Check size={14} class="shrink-0 text-primary" />}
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
  class: cls
}: {
  managing?: boolean;
  header?: boolean;
  selected: string | null;
  onPick: (id: string | null) => void;
  class?: string;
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
  const isCurrentExpired = !!current && placeStatus.value[current] === 'sign-in-required';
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
            isCurrentExpired={isCurrentExpired}
            activeLabel={activeLabel}
            class={cls}
          />
        </PopoverTrigger>
        <PopoverContent align={managing ? 'end' : 'start'} class="w-64 p-1">
          <Command>
            {showSearch && <CommandInput placeholder={words.searchPlaces} />}
            <CommandList class="max-h-64">
              <CommandEmpty>{words.noPlaces}</CommandEmpty>
              {options.map(({ id, name }) => (
                <PlaceOptionRow
                  key={id}
                  id={id}
                  name={name}
                  isSelected={current === id}
                  isExpired={!!id && placeStatus.value[id] === 'sign-in-required'}
                  managing={managing}
                  onSelect={() => {
                    onPick(id || null);
                    setOpen(false);
                  }}
                  onReconnect={() => {
                    setOpen(false);
                    void guarded(api.places.connect(id));
                  }}
                />
              ))}
            </CommandList>
          </Command>
          {!managing && (
            <div class="mt-1 flex items-center gap-1 border-t pt-1">
              <Button
                variant="ghost"
                size="sm"
                class="min-w-0 flex-1 justify-start px-2 text-xs font-medium text-foreground"
                onClick={() => {
                  setOpen(false);
                  setConnecting(true);
                }}
              >
                <Plus size={14} class="shrink-0 text-primary" />
                <span class="truncate">{words.connectAnotherCloud}</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                class="shrink-0 px-2 text-xs text-muted-foreground hover:text-foreground"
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

export function ConnectCloud({ class: cls }: { class?: string }) {
  const [open, setOpen] = useState(false);
  const words = copy.sidebar.footer;
  const label = places.value.length > 0 ? words.connectAnotherCloud : words.connectCloud;

  return (
    <>
      <Button variant="outline" size="sm" class={cn('w-full justify-start gap-2 bg-card text-xs font-medium', cls)} onClick={() => setOpen(true)}>
        <Plus size={14} class="shrink-0 text-primary" />
        <span class="truncate">{label}</span>
      </Button>
      <ConnectCloudDialog open={open} setOpen={setOpen} />
    </>
  );
}

type ConnectPhase = 'idle' | 'waiting' | 'error';

export function ConnectCloudDialog({ open, setOpen }: { open: boolean; setOpen: (open: boolean) => void }) {
  const [url, setUrl] = useState('');
  const [phase, setPhase] = useState<ConnectPhase>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const words = copy.sidebar.footer;

  useEffect(() => {
    if (!open) {
      setUrl('');
      setPhase('idle');
      setErrorMessage(null);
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
    setErrorMessage(null);
    setPhase('waiting');
    try {
      await api.places.connect(undefined, targetUrl);
      setOpen(false);
    } catch (error) {
      setErrorMessage(error instanceof Error && error.message ? error.message : words.connectFailed);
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
            <Button type="button" variant="outline" class="ml-auto" onClick={() => void api.places.connect(undefined, normalizedUrl).catch(() => undefined)}>
              {words.reopenBrowser}
            </Button>
          </>
        ) : (
          <div class="ml-auto flex items-center gap-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              {copy.common.cancel}
            </Button>
            <Button type="submit" form="connect-cloud-form" disabled={isSubmitting || !url.trim()}>
              {isSubmitting ? (
                <>
                  <Loader2 size={14} class="animate-spin" />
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
        <div class="enter flex flex-col items-center gap-3 py-4 text-center">
          <div class="grid size-12 place-items-center rounded-full border bg-secondary text-primary">
            <Loader2 size={20} class="animate-spin" />
          </div>
          <div class="space-y-1">
            <div class="flex items-center justify-center gap-2 text-[13px] font-medium">
              <span class="size-2 rounded-full bg-primary" />
              {words.waitingForBrowser}
            </div>
            <p class="text-xs text-muted-foreground">{words.waitingForBrowserHint(parsedHost)}</p>
          </div>
        </div>
      ) : (
        <form
          id="connect-cloud-form"
          class="space-y-2"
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
            class={cn(phase === 'error' && 'border-danger focus-visible:ring-danger')}
            placeholder={words.cloudAddress}
            onInput={(event) => {
              setUrl(event.currentTarget.value);
              if (phase === 'error') {
                setPhase('idle');
                setErrorMessage(null);
              }
            }}
          />
          {phase === 'error' && errorMessage ? (
            <p class="flex items-start gap-1.5 text-xs text-danger">
              <CircleAlert size={13} class="mt-0.5 shrink-0" />
              <span>{errorMessage}</span>
            </p>
          ) : (
            <p class="text-xs text-muted-foreground">{words.cloudAddressHint}</p>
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
  const isActiveExpired = !!activeHost && placeStatus.value[activeHost.id] === 'sign-in-required';

  return (
    <div class="mb-2 border-b px-2 pb-2">
      <PlacePicker header selected={placeFilter.value} onPick={(id) => void switchPlace(id)} />
      {isActiveExpired && activeHost && (
        <div class="enter mt-1.5 flex items-center gap-2 rounded-md border border-warning/35 bg-warning/10 px-2.5 py-1.5 text-xs">
          <CircleAlert size={13} class="shrink-0 text-warning" />
          <span class="min-w-0 flex-1 truncate text-muted-foreground">{words.signInRequired}</span>
          <button type="button" class="shrink-0 font-medium text-primary hover:underline" onClick={() => void guarded(api.places.connect(activeHost.id))}>
            {words.reconnect}
          </button>
        </div>
      )}
    </div>
  );
}
