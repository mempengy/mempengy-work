import { Check, ChevronDown, Cloud, Plus } from 'lucide-preact';
import { api } from '@/api';
import { places, placeFilter, placeStatus, workspaceTree, placeOf, setActiveWorkspace } from '../../state/library';
import { guarded } from '../../state/notice';
import { copy } from '../../../../themes/active';
import { Command, CommandInput, CommandItem, CommandList, CommandEmpty } from '../ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { useState } from 'preact/hooks';
import { Modal } from '../ui/dialog';
import { Input } from '../ui/input';
import { Button } from '../ui/button';

export function placeLabel(id: string | null) {
  return places.value.find((host) => host.id === id)?.name ?? copy.sidebar.footer.computer;
}

export function PlacePicker({ managing, selected, onPick }: { managing?: boolean; selected: string | null; onPick: (id: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const hosts = places.value;
  const words = copy.sidebar.footer;
  if (!hosts.length) {
    return null;
  }

  const options = [{ id: '', name: words.computer }, ...hosts];
  if (!managing) {
    options.unshift({ id: 'all', name: words.allPlaces(hosts.length) });
  }

  const current = selected ?? 'all';

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" class="max-w-full justify-start text-xs">
            <Cloud size={14} />
            <span class="truncate">{managing ? words.managing(placeLabel(selected)) : options.find((item) => item.id === current)?.name}</span>
            <ChevronDown size={12} />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" class="w-64 p-1">
          <Command>
            <CommandInput placeholder={words.searchPlaces} />
            <CommandList class="max-h-64">
              <CommandEmpty>{words.noPlaces}</CommandEmpty>
              {options.map(({ id, name }) => (
                <CommandItem
                  key={id}
                  value={`${name} ${id}`}
                  onSelect={() => {
                    onPick(id === 'all' ? null : id);
                    setOpen(false);
                  }}
                >
                  <span class="flex-1 truncate">{name}</span>
                  {current === id && <Check size={14} />}
                </CommandItem>
              ))}
            </CommandList>
          </Command>
          {!managing && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setOpen(false);
                setConnecting(true);
              }}
            >
              <Plus size={14} />
              {words.connectCloud}
            </Button>
          )}
        </PopoverContent>
      </Popover>
      <ConnectCloudDialog open={connecting} setOpen={setConnecting} />
    </>
  );
}

export function ConnectCloud() {
  const [open, setOpen] = useState(false);
  const words = copy.sidebar.footer;

  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        <Plus size={14} />
        {words.connectCloud}
      </Button>
      <ConnectCloudDialog open={open} setOpen={setOpen} />
    </>
  );
}

export function ConnectCloudDialog({ open, setOpen }: { open: boolean; setOpen: (open: boolean) => void }) {
  const [url, setUrl] = useState('');
  const words = copy.sidebar.footer;

  return (
    <Modal open={open} onOpenChange={setOpen} title={words.connectCloud} description={words.connectHint}>
      <form
        class="space-y-3"
        onSubmit={async (event) => {
          event.preventDefault();
          try {
            await api.places.connect(undefined, url.trim());
            setOpen(false);
          } catch (error) {
            await guarded(Promise.reject(error));
          }
        }}
      >
        <Input autoFocus type="url" required value={url} placeholder={words.cloudAddress} onInput={(event) => setUrl(event.currentTarget.value)} />
        <Button type="submit">{words.signIn}</Button>
      </form>
    </Modal>
  );
}

export function PlaceSwitch() {
  const words = copy.sidebar.footer;
  const hosts = places.value;
  if (!hosts.length) {
    return null;
  }

  return (
    <div class="mx-2 my-1 space-y-1">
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
      {hosts
        .filter(({ id }) => placeStatus.value[id] === 'sign-in-required')
        .map((host) => (
          <Button key={host.id} size="sm" variant="ghost" class="w-full justify-start text-warning" onClick={() => void guarded(api.places.connect(host.id))}>
            {words.webSignInTitle(host.name)}
          </Button>
        ))}
    </div>
  );
}
