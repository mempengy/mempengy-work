import { AlertCircle, ChevronDown, ExternalLink, LogOut } from 'lucide-preact';
import { type McpServerInfo } from '../../../../shared/ipc';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { useSettingsScope } from '../../state/settings-scope';
import { Card, ConfirmRemove } from './shared';
import { copy } from '../../../../themes/active';

function connectionStatus(server: McpServerInfo, isWaiting: boolean, authLabel: string) {
  if (isWaiting) {
    return <span class="animate-pulse">{copy.settings.connectors.status.waiting}</span>;
  }

  if (server.ok) {
    return copy.settings.connectors.status.connected(server.tools.length, authLabel);
  }

  return server.needsSignIn ? (
    <span class="text-warning">{copy.settings.connectors.status.needsSignIn}</span>
  ) : (
    <span class="text-danger">{copy.settings.connectors.status.failed}</span>
  );
}

interface SignInActionProps {
  server: McpServerInfo;
  isWaiting: boolean;
  isBusy: boolean;
  isSigningIn: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onCancel: () => void;
}

/** The one sign-in related button a connector offers, if any. */
function signInAction({ server, isWaiting, isBusy, isSigningIn, onSignIn, onSignOut, onCancel }: SignInActionProps) {
  if (isWaiting) {
    return (
      <Button size="sm" variant="outline" onClick={onCancel}>
        {copy.common.cancel}
      </Button>
    );
  }

  if (server.needsSignIn || (server.auth === 'oauth' && !server.ok)) {
    return (
      <Button size="sm" disabled={isBusy || isSigningIn} onClick={onSignIn}>
        <ExternalLink size={13} />
        {copy.settings.connectors.signIn}
      </Button>
    );
  }

  if (server.auth === 'oauth' && server.signedIn) {
    return (
      <Button size="sm" variant="ghost" disabled={isBusy} onClick={onSignOut}>
        <LogOut size={13} />
        {copy.settings.connectors.signOut}
      </Button>
    );
  }

  return null;
}

function ConnectorTools({ tools, isOpen, onToggle }: { tools: string[]; isOpen: boolean; onToggle: () => void }) {
  return (
    <>
      <button class="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground" aria-expanded={isOpen} onClick={onToggle}>
        <ChevronDown size={12} class={cn('transition-transform', !isOpen && '-rotate-90')} />
        {copy.settings.connectors.tools}
      </button>
      {isOpen && (
        <div class="enter-soft flex flex-wrap gap-1">
          {tools.map((tool) => (
            <code class="rounded-sm bg-muted px-1.5 py-0.5 text-[11px]">{tool}</code>
          ))}
        </div>
      )}
    </>
  );
}

interface ConnectorCardProps {
  server: McpServerInfo;
  authLabel: string;
  signing: string | null;
  isBusy: boolean;
  isToolsOpen: boolean;
  onToggleTools: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onRemove: () => void;
}

export function ConnectorCard({ server, authLabel, signing, isBusy, isToolsOpen, onToggleTools, onSignIn, onSignOut, onRemove }: ConnectorCardProps) {
  const { api } = useSettingsScope();
  const isWaiting = signing === server.name;

  return (
    <Card
      avatar={server.name[0].toUpperCase()}
      title={server.name}
      on={!!server.ok}
      status={connectionStatus(server, isWaiting, authLabel)}
      actions={
        <>
          {signInAction({
            server,
            isWaiting,
            isBusy,
            isSigningIn: signing !== null,
            onSignIn,
            onSignOut,
            onCancel: () => void api.mcp.cancelsignin(server.name)
          })}
          {server.plugin ? (
            <Badge title={copy.settings.connectors.manageInPlugins}>{copy.settings.connectors.fromPlugin(server.plugin)}</Badge>
          ) : (
            <ConfirmRemove label={copy.settings.connectors.remove(server.name)} disabled={isBusy || isWaiting} onConfirm={onRemove} />
          )}
        </>
      }
    >
      <div class="grid gap-1.5">
        <div class="truncate font-mono text-xs text-muted-foreground" title={server.target}>
          {server.target}
        </div>
        {server.secretNames.length > 0 && <div class="text-xs text-muted-foreground">{copy.settings.connectors.secretsSet(server.secretNames.join(', '))}</div>}
        {server.needsSignIn && !isWaiting && <div class="text-xs text-muted-foreground">{copy.settings.connectors.signInHint}</div>}
        {server.error && (
          <div class="flex items-start gap-1.5 rounded-md bg-danger/10 px-2 py-1.5 text-xs text-danger">
            <AlertCircle size={13} class="mt-px shrink-0" />
            <span class="select-text break-words">{server.error}</span>
          </div>
        )}
        {server.tools.length > 0 && <ConnectorTools tools={server.tools} isOpen={isToolsOpen} onToggle={onToggleTools} />}
      </div>
    </Card>
  );
}
