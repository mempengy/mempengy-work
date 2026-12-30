import { Ellipsis, Pencil, Plus, RefreshCw, LogOut, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, cn, ipcErrorMessage, notice } from '@mempengy/feature-api/renderer';
import { Button } from '@mempengy/ui/components/ui/button';
import { Card } from '@mempengy/ui/components/ui/card';
import { Modal } from '@mempengy/ui/components/ui/dialog';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@mempengy/ui/components/ui/menu';
import { Collapse } from '@mempengy/ui/components/ui/motion';
import type { GitLabServerView } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import type { AuthDialogProps } from './AuthDialog';
import { refreshConfig, reviewApi } from './state';

type AuthMode = AuthDialogProps['mode'];

function ServerRow({ server, onAuth, onRemoved }: { server: GitLabServerView; onAuth: (mode: AuthMode) => void; onRemoved: (serverId: string) => void }) {
  const [isConfirmingRemove, setIsConfirmingRemove] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const isDefault = server.id === 'gitlab.com';
  const isConnected = server.auth.isConnected;

  const handleSignOut = async () => {
    setIsBusy(true);
    try {
      const host = server.baseUrl
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '')
        .toLowerCase();
      const view = await api.gitCredentials.list();
      for (const credential of view.credentials) {
        if (credential.kind === 'gitlab' && credential.host.toLowerCase() === host) {
          await api.gitCredentials.remove(credential.id);
        }
      }

      await refreshConfig();
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setIsBusy(false);
    }
  };

  const handleRemove = async () => {
    setIsBusy(true);
    try {
      await reviewApi.removeGitLabServer(server.id);
      await refreshConfig();
      onRemoved(server.id);
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setIsBusy(false);
      setIsConfirmingRemove(false);
    }
  };

  const subtitle = isConnected ? `${server.baseUrl} · ${copy.home.connectedAs(server.auth.account ?? '')}` : `${server.baseUrl} · ${copy.remote.notConnected}`;

  return (
    <div className="px-3.5 py-3">
      <div className="flex items-center gap-3">
        <span className={cn('size-2 shrink-0 rounded-full', isConnected ? 'bg-success' : 'bg-muted-foreground/35')} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-medium text-foreground">{server.label}</div>
          <div className="truncate text-xs text-muted-foreground">{subtitle}</div>
        </div>
        {!isConnected && (
          <Button variant="outline" size="sm" onClick={() => onAuth({ kind: 'gitlab', serverId: server.id })}>
            {copy.remote.reconnect}
          </Button>
        )}
        <Menu>
          <MenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-7 shrink-0" aria-label={copy.thread.moreActions} disabled={isBusy}>
              <Ellipsis size={14} />
            </Button>
          </MenuTrigger>
          <MenuContent align="end" className="min-w-44">
            {!isDefault && (
              <MenuItem onSelect={() => onAuth({ kind: 'gitlab', serverId: server.id })}>
                <Pencil size={13} />
                {copy.remote.editOrRename}
              </MenuItem>
            )}
            <MenuItem onSelect={() => onAuth({ kind: 'gitlab', serverId: server.id })}>
              <RefreshCw size={13} />
              {isConnected ? copy.remote.reconnect : copy.remote.signIn}
            </MenuItem>
            {isConnected && (
              <MenuItem onSelect={() => void handleSignOut()}>
                <LogOut size={13} />
                {copy.remote.signOut}
              </MenuItem>
            )}
            {!isDefault && (
              <>
                <MenuSeparator />
                <MenuItem onSelect={() => setIsConfirmingRemove(true)} className="text-danger">
                  <Trash2 size={13} />
                  {copy.remote.removeServer}
                </MenuItem>
              </>
            )}
          </MenuContent>
        </Menu>
      </div>

      <Collapse open={isConfirmingRemove}>
        <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-danger/25 bg-danger/[0.06] px-3 py-2 text-xs">
          <span className="truncate font-medium text-danger">{copy.remote.removeServerConfirm(server.label)}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button variant="ghost" size="xs" onClick={() => setIsConfirmingRemove(false)}>
              {copy.remote.cancel}
            </Button>
            <Button variant="danger" size="xs" disabled={isBusy} onClick={() => void handleRemove()}>
              {copy.remote.removeServer}
            </Button>
          </div>
        </div>
      </Collapse>
    </div>
  );
}

/** Lists all configured GitLab servers with reconnect, edit/rename (via AuthDialog), sign out, add, and remove actions. */
export function GitLabServersDialog({
  open,
  servers,
  onClose,
  onAuth,
  onRemoved
}: {
  open: boolean;
  servers: GitLabServerView[];
  onClose: () => void;
  onAuth: (mode: AuthMode) => void;
  onRemoved: (serverId: string) => void;
}) {
  const openAuth = (mode: AuthMode) => {
    onClose();
    onAuth(mode);
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={copy.remote.manageServersTitle}
      description={copy.remote.manageServersBody}
      className="w-[480px]"
      footer={
        <>
          <Button variant="outline" size="sm" onClick={() => openAuth({ kind: 'gitlab', isAddingServer: true })}>
            <Plus size={12} />
            {copy.remote.addServer}
          </Button>
          <span className="flex-1" />
          <Button onClick={onClose}>{copy.remote.done}</Button>
        </>
      }
    >
      <Card className="divide-y overflow-clip">
        {servers.map((server) => (
          <ServerRow key={server.id} server={server} onAuth={openAuth} onRemoved={onRemoved} />
        ))}
      </Card>
    </Modal>
  );
}
