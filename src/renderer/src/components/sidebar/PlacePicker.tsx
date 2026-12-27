import { Check, ChevronDown, CircleAlert, Cloud, Loader2, Monitor, Plus } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { api } from '@/api';
import { places, placeFilter, placeStatus, workspaceTree, placeOf, setActiveWorkspace } from '../../state/library';
import { guarded } from '../../state/notice';
import { copy } from '../../../../themes/active';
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

export function PlacePicker({
  managing,
  selected,
  onPick,
  class: cls
}: {
  managing?: boolean;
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
  if (!managing) {
    options.unshift({ id: 'all', name: words.allPlaces });
  }

  const current = selected ?? 'all';
  const hasExpired = hosts.some((host) => placeStatus.value[host.id] === 'sign-in-required');
  const activeLabel = managing ? words.managing(placeLabel(selected)) : (options.find((item) => item.id === current)?.name ?? words.allPlaces);
  const isLocalSelected = managing && !selected;

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            class={cn(
              'h-8 max-w-full justify-start gap-2 rounded-md border bg-card px-2.5 text-xs font-medium text-foreground shadow-none hover:bg-accent',
              !managing && 'w-full',
              cls
            )}
          >
            {isLocalSelected ? <Monitor size={14} class="shrink-0 text-primary" /> : <Cloud size={14} class="shrink-0 text-primary" />}
            <span class="min-w-0 flex-1 truncate text-left">{activeLabel}</span>
            {!managing && hasExpired && <span class="size-2 shrink-0 rounded-full bg-warning" title={words.signInRequired} />}
            <ChevronDown size={12} class="shrink-0 text-muted-foreground" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align={managing ? 'end' : 'start'} class="w-64 p-1">
          <Command>
            <CommandInput placeholder={words.searchPlaces} />
            <CommandList class="max-h-64">
              <CommandEmpty>{words.noPlaces}</CommandEmpty>
              {options.map(({ id, name }) => {
                const isExpired = !!id && id !== 'all' && placeStatus.value[id] === 'sign-in-required';

                return (
                  <CommandItem
                    key={id}
                    value={`${name} ${id}`}
                    onSelect={() => {
                      onPick(id === 'all' ? null : id);
                      setOpen(false);
                    }}
                  >
                    {id === '' ? <Monitor size={13} class="shrink-0 text-muted-foreground" /> : <Cloud size={13} class="shrink-0 text-muted-foreground" />}
                    <span class="flex-1 truncate">{name}</span>
                    {isExpired && <span class="size-2 shrink-0 rounded-full bg-warning" />}
                    {current === id && <Check size={14} class="shrink-0 text-primary" />}
                  </CommandItem>
                );
              })}
            </CommandList>
          </Command>
          {!managing && (
            <div class="mt-1 border-t pt-1">
              <Button
                variant="ghost"
                size="sm"
                class="w-full justify-start px-2 text-xs font-medium text-foreground"
                onClick={() => {
                  setOpen(false);
                  setConnecting(true);
                }}
              >
                <Plus size={14} class="text-primary" />
                {words.connectAnotherCloud}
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

  const parsedHost = (() => {
    try {
      return new URL(url.trim()).host;
    } catch {
      return url.trim();
    }
  })();

  const startConnect = async () => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl || isSubmitting) {
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    setPhase('waiting');
    try {
      await api.places.connect(undefined, trimmedUrl);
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
            <Button type="button" variant="outline" class="ml-auto" onClick={() => void api.places.connect(undefined, url.trim()).catch(() => undefined)}>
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
            type="url"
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

  const expiredHosts = hosts.filter(({ id }) => placeStatus.value[id] === 'sign-in-required');

  return (
    <div class="mx-3 mt-3 space-y-1.5">
      <PlacePicker
        selected={placeFilter.value}
        onPick={(id) => {
          placeFilter.value = id;
          const workspace = workspaceTree.value.workspaces.find((item) => (placeOf(item.id) ?? '') === id);
          if (workspace) {
            setActiveWorkspace(workspace.id);
          }
        }}
      />
      {expiredHosts.map((host) => (
        <div key={host.id} class="enter flex items-center gap-2 rounded-md border border-warning/35 bg-warning/10 px-2.5 py-1.5 text-xs">
          <CircleAlert size={13} class="shrink-0 text-warning" />
          <span class="min-w-0 flex-1 truncate font-medium">{host.name}</span>
          <button type="button" class="shrink-0 font-medium text-primary hover:underline" onClick={() => void guarded(api.places.connect(host.id))}>
            {words.reconnect}
          </button>
        </div>
      ))}
    </div>
  );
}
