import { Check, CircleAlert, ExternalLink } from 'lucide-react';
import { invokeAtPlace } from '@/api';
import { usePaneThreadId } from '@/pane-context';
import { placeOf } from '../../state/library';
import { openPlugins, pluginSection } from '@/state';
import type { McpServerInfo } from '@mempengy/shared/ipc';
import type { Block } from '@mempengy/shared/transcript';
import { copy } from '@mempengy/themes/active';
import { useConnectorList } from '../settings/connector-list';
import { Button } from '../ui/button';
import { needsSignIn } from './ConnectorRows';

type ToolBlock = Extract<Block, { kind: 'tool' }>;

function openConnectors() {
  pluginSection.value = 'connectors';
  openPlugins();
}

/** The card's two lines for how the connector stands. */
function describe(server: McpServerInfo, isWaiting: boolean): { title: string; detail: string } {
  const { card, status, signInHint } = copy.settings.connectors;
  if (needsSignIn(server)) {
    return { title: card.needsSignIn(server.name), detail: isWaiting ? status.waiting : signInHint };
  }

  if (server.ok === false) {
    return { title: card.failed(server.name), detail: card.needsKey };
  }

  return { title: card.ready(server.name, server.tools.length), detail: card.fromNext };
}

/** Where a connector the agent added stands now, with the button for what only the user can do. */
function ConnectorState({ name }: { name: string }) {
  const place = placeOf(usePaneThreadId());
  const { list, err, signing, busy, signIn } = useConnectorList(place);
  const server = list?.find((entry) => entry.name === name);
  // Not tried yet, or removed since: nothing to say.
  if (!server || (server.ok === undefined && !server.needsSignIn)) {
    return null;
  }

  const words = copy.settings.connectors;
  const isWaiting = signing === name;
  const isSignInDue = needsSignIn(server);
  const isFailed = !isSignInDue && server.ok === false;
  const { title, detail } = describe(server, isWaiting);

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3.5 py-2.5 text-[13px]">
      {server.ok ? <Check size={14} className="shrink-0 text-success" /> : <CircleAlert size={14} className="shrink-0 text-warning" />}
      <div className="mr-auto min-w-0">
        <p className="font-medium">{title}</p>
        <p className="text-xs text-muted-foreground">{detail}</p>
        {err && <p className="break-words text-xs text-danger">{err}</p>}
      </div>
      {isWaiting && (
        <Button size="sm" variant="outline" onClick={() => void invokeAtPlace(place, 'mcp:cancelsignin', name)}>
          {copy.common.cancel}
        </Button>
      )}
      {isSignInDue && !isWaiting && (
        <Button size="sm" disabled={busy} onClick={() => void signIn(name)}>
          <ExternalLink size={13} />
          {words.signIn}
        </Button>
      )}
      {isFailed && (
        <Button size="sm" variant="outline" onClick={openConnectors}>
          {words.card.open}
        </Button>
      )}
    </div>
  );
}

/** Drawn under a `connector_add` call that went through. */
export function AddedConnectorCard({ b }: { b: ToolBlock }) {
  const hasAdded = b.name === 'connector_add' && b.state === 'done' && !!b.output && !b.output.startsWith('Error: ');

  return hasAdded ? <ConnectorState name={String(b.args.name ?? '')} /> : null;
}
