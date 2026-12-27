import { Check, CircleAlert } from 'lucide-preact';
import { invokeAtPlace } from '@/api';
import { usePaneThreadId } from '@/pane-context';
import { placeOf } from '../../state/library';
import type { McpServerInfo } from '../../../../shared/ipc';
import { useConnectorList } from '../settings/connector-list';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { needsSignIn } from './ConnectorRows';
import { copy } from '../../../../themes/active';

function StatusLine({ server, isWaiting }: { server: McpServerInfo; isWaiting: boolean }) {
  const words = copy.settings.connectors.status;
  if (isWaiting) {
    return <span class="animate-pulse">{words.waiting}</span>;
  }

  if (server.ok) {
    return (
      <>
        <Check size={14} />
        {copy.chat.connectorDialog.connected(server.tools.length)}
      </>
    );
  }

  return (
    <>
      <CircleAlert size={14} class="text-warning" />
      {needsSignIn(server) ? words.needsSignIn : words.failed}
    </>
  );
}

type Connectors = ReturnType<typeof useConnectorList>;

/** Signing in and forgetting the sign-in, for connectors that use one. */
function AuthActions({ server, connectors }: { server: McpServerInfo; connectors: Connectors }) {
  const place = placeOf(usePaneThreadId());
  const { busy, signing, run, signIn } = connectors;
  const words = copy.chat.connectorDialog;
  if (signing === server.name) {
    return (
      <Button size="sm" variant="outline" onClick={() => void invokeAtPlace(place, 'mcp:cancelsignin', server.name)}>
        {copy.common.cancel}
      </Button>
    );
  }

  if (server.auth !== 'oauth') {
    return null;
  }

  return (
    <>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void signIn(server.name)}>
        {server.signedIn ? words.reauthenticate : words.authenticate}
      </Button>
      {server.signedIn && (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(invokeAtPlace(place, 'mcp:signout', server.name))}>
          {words.clear}
        </Button>
      )}
    </>
  );
}

/** One connector: whether it is connected, its sign-in, and where it came from. */
export function ConnectorDialog({ name, onClose, onBack }: { name: string; onClose: () => void; onBack: () => void }) {
  const connectors = useConnectorList(placeOf(usePaneThreadId()));
  const server = connectors.list?.find((entry) => entry.name === name);

  return (
    <Modal open onOpenChange={(isOpen) => !isOpen && onClose()} onBack={onBack} title={name}>
      <div class="grid gap-3 text-[13px]">
        {connectors.err && <Alert>{connectors.err}</Alert>}
        {server && (
          <>
            <div class="flex min-h-8 flex-wrap items-center gap-2 text-muted-foreground">
              <span class="mr-auto flex items-center gap-1.5">
                <StatusLine server={server} isWaiting={connectors.signing === name} />
              </span>
              <AuthActions server={server} connectors={connectors} />
            </div>
            {server.error && <p class="break-words text-xs text-danger">{server.error}</p>}
            {server.plugin && <p class="text-muted-foreground">{copy.chat.connectorDialog.fromPlugin(server.plugin)}</p>}
          </>
        )}
      </div>
    </Modal>
  );
}
