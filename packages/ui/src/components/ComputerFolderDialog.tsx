import { ArrowUp, Folder } from 'lucide-preact';
import { useCallback, useEffect, useState } from 'preact/hooks';
import type { ComputerFolders } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import { browseComputer, closeComputerFolders, computerFolderRequest, type ComputerFolderRequest } from '../state/computer-folders';
import { Button } from './ui/button';
import { Modal } from './ui/dialog';

/** What the browser shows: the folder it is looking at, or why it cannot. */
function useListing() {
  const request = computerFolderRequest.value;
  const [listing, setListing] = useState<ComputerFolders | null>(null);
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const look = useCallback(async (asking: ComputerFolderRequest, path?: string) => {
    setIsLoading(true);
    setError('');
    try {
      const next = await browseComputer(asking, path);
      if (next) {
        setListing(next);
      } else {
        setError(copy.dialogs.project.computerFolders.notOnComputer);
      }
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    setListing(null);
    if (request) {
      void look(request);
    }
  }, [request, look]);

  return { listing, error, isLoading, open: (path: string) => request && look(request, path) };
}

/** Browses the folders of the computer that serves a workspace, to choose a project's folder. */
export function ComputerFolderDialog() {
  const request = computerFolderRequest.value;
  const { listing, error, isLoading, open } = useListing();
  const words = copy.dialogs.project.computerFolders;

  return (
    <Modal
      open={!!request}
      onOpenChange={(isOpen) => !isOpen && closeComputerFolders(null)}
      title={words.title}
      description={words.detail}
      footer={
        <div class="ml-auto flex items-center gap-2">
          <Button type="button" variant="ghost" onClick={() => closeComputerFolders(null)}>
            {copy.common.cancel}
          </Button>
          <Button type="button" disabled={!listing || isLoading} onClick={() => listing && closeComputerFolders(listing.path)}>
            {words.choose}
          </Button>
        </div>
      }
    >
      <div class="space-y-2">
        <div class="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={words.up}
            title={words.up}
            disabled={!listing?.parent || isLoading}
            onClick={() => listing?.parent && void open(listing.parent)}
          >
            <ArrowUp size={14} />
          </Button>
          <span class="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={listing?.path}>
            {listing?.path ?? ''}
          </span>
        </div>
        {error && (
          <p role="alert" class="enter text-xs text-danger">
            {error}
          </p>
        )}
        <ul class="enter max-h-64 divide-y overflow-y-auto rounded-lg border">
          {isLoading && !listing && <li class="px-3 py-2 text-xs text-muted-foreground">{words.loading}</li>}
          {listing?.folders.length === 0 && !isLoading && <li class="px-3 py-2 text-xs text-muted-foreground">{words.empty}</li>}
          {listing?.folders.map((name) => (
            <li key={name}>
              <button
                type="button"
                class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] transition-colors hover:bg-accent"
                onClick={() => void open(`${listing.path.replace(/\/$/, '')}/${name}`)}
              >
                <Folder size={14} class="shrink-0 text-muted-foreground" />
                <span class="truncate">{name}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
