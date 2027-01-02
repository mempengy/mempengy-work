import { Check, ChevronDown, Cloud, Monitor } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { WorkspaceInfo } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import { notice, noticeText } from '../state/notice';
import { isWorkspaceHostAvailable, createWorkspace, renameWorkspace } from '../state/projects';
import { places, placeFilter, placeOf } from '../state/library';
import { Modal } from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './ui/menu';

function WorkspaceLocation({ targetPlace, onPick, isAvailable }: { targetPlace: string; onPick: (id: string) => void; isAvailable: boolean }) {
  const hosts = places.value;
  const selectedHost = targetPlace ? hosts.find((host) => host.id === targetPlace) : null;
  const currentLabel = !isAvailable ? copy.dialogs.workspace.hostUnavailable : (selectedHost?.name ?? copy.sidebar.footer.computer);

  return (
    <div className="enter space-y-1.5">
      <Label>{copy.dialogs.workspace.location}</Label>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="outline" size="sm" className="h-9 w-full justify-start gap-2 rounded-md border bg-background px-3 text-xs font-medium shadow-none">
            {targetPlace ? <Cloud size={14} className="shrink-0 text-primary" /> : <Monitor size={14} className="shrink-0 text-primary" />}
            <span className="min-w-0 flex-1 truncate text-left">{currentLabel}</span>
            <ChevronDown size={13} className="shrink-0 text-muted-foreground" />
          </Button>
        </MenuTrigger>
        <MenuContent align="start" className="w-[var(--radix-dropdown-menu-trigger-width)]">
          <MenuItem onSelect={() => onPick('')}>
            <Monitor size={13} className="shrink-0 text-muted-foreground" />
            <span className="flex-1 truncate">{copy.sidebar.footer.computer}</span>
            {targetPlace === '' && <Check size={14} className="shrink-0 text-primary" />}
          </MenuItem>
          {hosts.map((host) => (
            <MenuItem key={host.id} onSelect={() => onPick(host.id)}>
              <Cloud size={13} className="shrink-0 text-muted-foreground" />
              <span className="flex-1 truncate">{host.name}</span>
              {targetPlace === host.id && <Check size={14} className="shrink-0 text-primary" />}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    </div>
  );
}

function workspaceSubmitLabel(workspace: WorkspaceInfo | null, targetLabel?: string) {
  if (workspace) {
    return copy.common.save;
  }

  return targetLabel ? copy.dialogs.workspace.createIn(targetLabel) : copy.dialogs.workspace.create;
}

function useWorkspaceForm(open: boolean, workspace: WorkspaceInfo | null, onOpenChange: (isOpen: boolean) => void) {
  const [name, setName] = useState('');
  const [targetPlace, setTargetPlace] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hosts = places.value;
  const placeId = workspace ? placeOf(workspace.id) : targetPlace || null;
  const isAvailable = isWorkspaceHostAvailable(placeId);
  const showLocation = !workspace && (hosts.length > 0 || !!targetPlace);
  const targetLabel = placeId ? hosts.find((host) => host.id === placeId)?.name : copy.sidebar.footer.computer;

  useEffect(() => {
    if (open) {
      setError(null);
      setName(workspace?.name ?? '');
      setTargetPlace(placeFilter.peek() ?? '');
    }
  }, [open, workspace]);

  const canSubmit = isAvailable && !busy && !!name.trim();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) {
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const saved = workspace ? await renameWorkspace(workspace.id, name.trim()) : await createWorkspace(name.trim(), placeId);
      if (saved) {
        onOpenChange(false);
      } else {
        setError(noticeText(notice.peek()));
      }
    } finally {
      setBusy(false);
    }
  };

  return { name, setName, targetPlace, setTargetPlace, isAvailable, showLocation, targetLabel, canSubmit, submit, error };
}

export function WorkspaceDialog({
  open,
  onOpenChange,
  workspace
}: {
  open: boolean;
  onOpenChange: (isOpen: boolean) => void;
  workspace: WorkspaceInfo | null;
}) {
  const { name, setName, targetPlace, setTargetPlace, isAvailable, showLocation, targetLabel, canSubmit, submit, error } = useWorkspaceForm(
    open,
    workspace,
    onOpenChange
  );
  const submitLabel = workspaceSubmitLabel(workspace, showLocation ? targetLabel : undefined);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={workspace ? copy.dialogs.workspace.rename : copy.dialogs.workspace.new}
      description={copy.dialogs.workspace.detail}
      footer={
        <div className="ml-auto flex items-center gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {copy.common.cancel}
          </Button>
          <Button type="submit" form="workspace-dialog-form" disabled={!canSubmit}>
            {submitLabel}
          </Button>
        </div>
      }
    >
      <form id="workspace-dialog-form" onSubmit={submit} className="space-y-4">
        {showLocation && <WorkspaceLocation targetPlace={targetPlace} onPick={setTargetPlace} isAvailable={isAvailable} />}
        {(!isAvailable || error) && (
          <p role="alert" className="enter text-xs text-danger">
            {isAvailable ? error : copy.dialogs.workspace.hostUnavailable}
          </p>
        )}
        <div>
          <Label className="mb-1.5">{copy.common.name}</Label>
          <Input autoFocus placeholder={copy.dialogs.workspace.example} value={name} onChange={(e) => setName((e.target as HTMLInputElement).value)} />
        </div>
      </form>
    </Modal>
  );
}
