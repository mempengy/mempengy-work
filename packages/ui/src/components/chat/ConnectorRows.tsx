import { ChevronDown } from 'lucide-react';
import { useEffect, useState } from 'react';
import { invokeAtPlace } from '@/api';
import { placeOf } from '../../state/library';
import { cn } from '@/lib/utils';
import type { McpServerInfo } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';

/** Whether a connector waits for the user to sign in. */
export const needsSignIn = (server: McpServerInfo) => !!server.needsSignIn || (server.auth === 'oauth' && !server.ok);

/**
 * The configured connectors: named at once, so that their rows are there when the menu opens. Whether each one works is asked only
 * once it has, as that connects to them.
 */
export function useConnectors(isOpen: boolean, threadId: string) {
  const place = placeOf(threadId);
  const [list, setList] = useState<McpServerInfo[] | null>(null);
  useEffect(() => {
    let isStale = false;
    const keep = (next: McpServerInfo[]) => void (!isStale && setList(next));
    void invokeAtPlace(place, 'mcp:configured').then(keep, () => {});
    if (isOpen) {
      void invokeAtPlace(place, 'mcp:list').then(keep, () => {});
    }

    return () => void (isStale = true);
  }, [isOpen, place]);

  return list;
}

function ConnectorStatus({ server }: { server: McpServerInfo }) {
  // Not tried yet.
  if (server.ok === undefined && !server.needsSignIn) {
    return null;
  }

  if (needsSignIn(server)) {
    return <span className="shrink-0 text-warning">{copy.chat.environment.connect}</span>;
  }

  return server.ok ? null : <span className="shrink-0 text-danger">{copy.chat.environment.failed}</span>;
}

/** The connectors a chat can use, each opening its details. */
export function ConnectorRows({ list, rowClass, onOpen }: { list: McpServerInfo[] | null; rowClass: string; onOpen: (name: string) => void }) {
  const [isOpen, setOpen] = useState(true);
  const words = copy.chat.environment;

  return (
    <>
      <button type="button" aria-expanded={isOpen} className="flex h-8 items-center gap-1 px-2 text-[13px] font-medium" onClick={() => setOpen(!isOpen)}>
        {words.connectors}
        <ChevronDown size={13} className={cn('text-muted-foreground transition-transform', !isOpen && '-rotate-90')} />
      </button>
      {isOpen && (
        <div className="scroll-y max-h-52">
          {list?.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">{words.noConnectors}</p>}
          {list?.map((server) => (
            <button key={server.name} type="button" className={`${rowClass} transition-colors hover:bg-accent`} onClick={() => onOpen(server.name)}>
              <span className="grid size-5 shrink-0 place-items-center rounded border text-[11px] text-muted-foreground">{server.name[0].toUpperCase()}</span>
              <span className="min-w-0 flex-1 truncate">{server.name}</span>
              <ConnectorStatus server={server} />
            </button>
          ))}
        </div>
      )}
    </>
  );
}
