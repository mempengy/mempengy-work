import { FolderOpen, X } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import type { ProjectInfo, WorkspaceInfo } from '../../../shared/ipc';
import { appMode, baseName, createProject, createWorkspace, pickProjectFolder, renameWorkspace, updateProject, workspaceTree } from '@/state';
import { Modal } from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Select } from './ui/select';
import { Textarea } from './ui/textarea';
import { api } from '@/api';
import { cn } from '@/lib/utils';
import { personaName } from '../state';
import { copy } from '../../../themes/active';

export function WorkspaceDialog({
  open,
  onOpenChange,
  workspace
}: {
  open: boolean;
  onOpenChange: (isOpen: boolean) => void;
  workspace: WorkspaceInfo | null;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setName(workspace?.name ?? '');
    }
  }, [open, workspace]);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!name.trim() || busy) {
      return;
    }

    setBusy(true);
    try {
      if (workspace) {
        await renameWorkspace(workspace.id, name.trim());
      } else {
        await createWorkspace(name.trim());
      }

      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={workspace ? copy.dialogs.workspace.rename : copy.dialogs.workspace.new}
      description={copy.dialogs.workspace.detail}
    >
      <form onSubmit={submit} class="space-y-4">
        <div>
          <Label class="mb-1.5">{copy.common.name}</Label>
          <Input autoFocus placeholder={copy.dialogs.workspace.example} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        </div>
        <div class="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {copy.common.cancel}
          </Button>
          <Button type="submit" disabled={busy || !name.trim()}>
            {workspace ? copy.common.save : copy.dialogs.workspace.create}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function ProjectDialog({
  open,
  onOpenChange,
  workspaceId,
  project
}: {
  open: boolean;
  onOpenChange: (isOpen: boolean) => void;
  workspaceId: string;
  project: ProjectInfo | null;
}) {
  const [name, setName] = useState('');
  const [wsId, setWsId] = useState(workspaceId);
  const [instructions, setInstructions] = useState('');
  // The first folder is the main one; the rest are the added folders.
  const [folders, setFolders] = useState<string[]>([]);
  const [missing, setMissing] = useState<string[]>([]);
  const [folderError, setFolderError] = useState('');
  const folderPath = folders[0] ?? null;
  const [allowed, setAllowed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  // A code project always works in a folder, so the folder is required and cannot be unlinked.
  const code = (project?.mode ?? appMode.value) === 'code';

  useEffect(() => {
    if (!open) {
      return;
    }

    setName(project?.name ?? '');
    setWsId(project?.workspaceId ?? workspaceId);
    setInstructions(project?.instructions ?? '');
    setFolders(project ? [...(project.folderPath ? [project.folderPath] : []), ...project.extraFolders] : []);
    setFolderError('');
    setMissing([]);
    if (project) {
      void api.projects.missingFolders(project.id).then(setMissing, () => {});
    }

    setAllowed(project?.allowedCommands ?? []);
  }, [open, project, workspaceId]);

  /** Adds a folder, or with `at` replaces the one there. */
  const pick = async (at = folders.length) => {
    const picked = await pickProjectFolder();
    if (!picked) {
      return;
    }

    const clash = folders.find((folder, i) => i !== at && (folder === picked || folder.startsWith(`${picked}/`) || picked.startsWith(`${folder}/`)));
    if (clash) {
      return setFolderError(clash === picked ? copy.dialogs.project.folderTaken : copy.dialogs.project.overlap(baseName(picked), baseName(clash)));
    }

    setFolderError('');
    setFolders(at < folders.length ? folders.map((folder, i) => (i === at ? picked : folder)) : [...folders, picked]);
    if (!name.trim()) {
      setName(baseName(picked) ?? '');
    }
  };

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!name.trim() || busy || (code && !folderPath)) {
      return;
    }

    setBusy(true);
    try {
      const extraFolders = folders.slice(1);
      // A refused save keeps the dialog open, so nothing typed is lost.
      const saved = project
        ? await updateProject(project.id, { name: name.trim(), workspaceId: wsId, instructions, folderPath, extraFolders, allowedCommands: allowed })
        : await createProject(wsId, name.trim(), instructions, folderPath, appMode.value, extraFolders);
      if (!saved) {
        return;
      }

      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  const workspaces = workspaceTree.value.workspaces;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={project ? copy.dialogs.project.settings : copy.dialogs.project.new}
      description={code ? copy.dialogs.project.codeDetail : copy.dialogs.project.workDetail}
    >
      <form onSubmit={submit} class="space-y-4">
        <div>
          <Label class="mb-1.5">{copy.dialogs.project.name}</Label>
          <Input autoFocus placeholder={copy.dialogs.project.nameExample} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        </div>

        {project && workspaces.length > 1 && (
          <div>
            <Label class="mb-1.5">{copy.dialogs.project.workspace}</Label>
            <Select value={wsId} onChange={(e) => setWsId((e.target as HTMLSelectElement).value)}>
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </Select>
          </div>
        )}

        <div>
          <Label class="mb-1.5">{code ? copy.dialogs.project.folders : copy.dialogs.project.foldersOptional}</Label>
          {folders.length === 0 && (
            <p class="mb-2 text-[13px] text-muted-foreground">{code ? copy.dialogs.project.chooseFolder : copy.dialogs.project.noFolder}</p>
          )}
          {folders.length > 0 && (
            <ul class="mb-2 divide-y rounded-md border bg-muted/40">
              {folders.map((folder, i) => (
                <li key={folder} class="flex items-center gap-2 py-1 pl-3 pr-1.5 text-[13px]">
                  <FolderOpen size={14} class="shrink-0 text-muted-foreground" />
                  <div class="min-w-0 flex-1" title={folder}>
                    <div class="flex items-center gap-2">
                      <span class="truncate font-medium">{baseName(folder)}</span>
                      {i === 0 && folders.length > 1 && (
                        <span class="rounded-full border px-1.5 text-[10px] text-muted-foreground">{copy.dialogs.project.main}</span>
                      )}
                    </div>
                    <div class={cn('truncate text-xs', missing.includes(folder) ? 'text-warning' : 'text-muted-foreground')}>
                      {missing.includes(folder) ? copy.dialogs.project.missingFolder(folder) : folder}
                    </div>
                  </div>
                  {i > 0 && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setFolders([folder, ...folders.filter((other) => other !== folder)])}>
                      {copy.dialogs.project.setMain}
                    </Button>
                  )}
                  {(folders.length === 1 || missing.includes(folder)) && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => pick(i)}>
                      {missing.includes(folder) ? copy.dialogs.project.locate : copy.dialogs.project.change}
                    </Button>
                  )}
                  {(!code || folders.length > 1) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={copy.dialogs.project.removeNamed(baseName(folder))}
                      title={copy.dialogs.project.remove}
                      onClick={() => setFolders(folders.filter((other) => other !== folder))}
                    >
                      <X size={14} />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <Button type="button" variant="outline" size="sm" onClick={() => pick()}>
            {copy.dialogs.project.addFolder}
          </Button>
          {folderError && (
            <p class="mt-1.5 text-xs text-warning" role="alert">
              {folderError}
            </p>
          )}
          {folders.length > 1 && <p class="mt-1.5 text-xs text-muted-foreground">{copy.dialogs.project.mainNote(personaName())}</p>}
        </div>

        {project && allowed.length > 0 && (
          <div>
            <Label class="mb-1.5">{copy.dialogs.project.allowedCommands}</Label>
            <div class="flex flex-wrap gap-1.5">
              {allowed.map((command) => (
                <span key={command} class="inline-flex items-center gap-1 rounded-md border bg-muted/40 py-0.5 pl-2 pr-1 font-mono text-xs">
                  {command}
                  <button
                    type="button"
                    aria-label={copy.dialogs.project.stopAllowing(command)}
                    class="rounded p-0.5 text-muted-foreground hover:text-foreground"
                    onClick={() => setAllowed(allowed.filter((other) => other !== command))}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
            <p class="mt-1.5 text-xs text-muted-foreground">{copy.dialogs.project.allowedNote}</p>
          </div>
        )}

        <div>
          <Label class="mb-1.5">{copy.dialogs.project.instructions}</Label>
          <Textarea
            class="h-28"
            placeholder={copy.dialogs.project.instructionsExample}
            value={instructions}
            onInput={(e) => setInstructions((e.target as HTMLTextAreaElement).value)}
          />
        </div>

        <div class="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {copy.common.cancel}
          </Button>
          <Button type="submit" disabled={busy || !name.trim() || (code && !folderPath)}>
            {project ? copy.common.saveChanges : copy.dialogs.project.create}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
