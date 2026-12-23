import { ChevronDown } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { cn } from '@/lib/utils';
import type { McpServerInfo } from '../../../../shared/ipc';
import { useConnectorList } from '../settings/connector-list';
import { copy } from '../../../../themes/active';

/** Whether a connector waits for the user to sign in. */
export const needsSignIn = (server: McpServerInfo) => !!server.needsSignIn || (server.auth === 'oauth' && !server.ok);

function ConnectorStatus({ server }: { server: McpServerInfo }) {
  if (needsSignIn(server)) {
    return <span class="shrink-0 text-warning">{copy.chat.environment.connect}</span>;
  }

  return server.ok ? null : <span class="shrink-0 text-danger">{copy.chat.environment.failed}</span>;
}

/** The connectors a chat can use, each opening its details. */
export function ConnectorRows({ rowClass, onOpen }: { rowClass: string; onOpen: (name: string) => void }) {
  const { list } = useConnectorList();
  const [isOpen, setOpen] = useState(true);
  const words = copy.chat.environment;

  return (
    <>
      <button type="button" aria-expanded={isOpen} class="flex h-8 items-center gap-1 px-2 text-[13px] font-medium" onClick={() => setOpen(!isOpen)}>
        {words.connectors}
        <ChevronDown size={13} class={cn('text-muted-foreground transition-transform', !isOpen && '-rotate-90')} />
      </button>
      {isOpen && (
        <div class="scroll-y max-h-52">
          {list?.length === 0 && <p class="px-2 py-1 text-xs text-muted-foreground">{words.noConnectors}</p>}
          {list?.map((server) => (
            <button key={server.name} type="button" class={`${rowClass} transition-colors hover:bg-accent`} onClick={() => onOpen(server.name)}>
              <span class="grid size-5 shrink-0 place-items-center rounded border text-[11px] text-muted-foreground">{server.name[0].toUpperCase()}</span>
              <span class="min-w-0 flex-1 truncate">{server.name}</span>
              <ConnectorStatus server={server} />
            </button>
          ))}
        </div>
      )}
    </>
  );
}
