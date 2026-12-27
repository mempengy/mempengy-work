import { Cloud, Monitor } from 'lucide-preact';
import type { Place } from '../../../shared/places';
import { cn } from '@/lib/utils';
import { places, placeFilter, placeOf } from '../state/library';
import { useEffect, useState } from 'preact/hooks';
import type { ProjectInfo, WorkspaceInfo } from '../../../shared/ipc';
import { appMode, baseName, createProject, createWorkspace, renameWorkspace, updateProject, workspaceTree } from '@/state';
import { Modal } from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Select } from './ui/select';
import { Textarea } from './ui/textarea';
import { api } from '@/api';
import { copy } from '../../../themes/active';
import { renderSurface } from '../surface';
import { useProjectFolders, FolderField, AllowedCommands } from './project-folders';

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
  const [targetPlace, setTargetPlace] = useState('');
  const [busy, setBusy] = useState(false);
  const hosts = places.value;
  const showLocation = !workspace && hosts.length > 0;
  const targetLabel = hosts.find((host) => host.id === targetPlace)?.name ?? copy.sidebar.footer.computer;

  useEffect(() => {
    if (open) {
      setName(workspace?.name ?? '');
      setTargetPlace(placeFilter.peek());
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
        await createWorkspace(name.trim(), targetPlace || null);
      }

      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  let submitLabel = copy.dialogs.workspace.create;
  if (workspace) {
    submitLabel = copy.common.save;
  } else if (showLocation) {
    submitLabel = copy.dialogs.workspace.createIn(targetLabel);
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={workspace ? copy.dialogs.workspace.rename : copy.dialogs.workspace.new}
      description={copy.dialogs.workspace.detail}
      footer={
        <div class="ml-auto flex items-center gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {copy.common.cancel}
          </Button>
          <Button type="submit" form="workspace-dialog-form" disabled={busy || !name.trim()}>
            {submitLabel}
          </Button>
        </div>
      }
    >
      <form id="workspace-dialog-form" onSubmit={submit} class="space-y-4">
        {showLocation && (
          <div class="enter space-y-1.5">
            <Label>{copy.dialogs.workspace.location}</Label>
            <div class="flex items-center gap-2 rounded-md border bg-background px-2.5">
              {targetPlace ? <Cloud size={14} class="shrink-0 text-primary" /> : <Monitor size={14} class="shrink-0 text-primary" />}
              <Select
                value={targetPlace}
                class="h-8 flex-1 border-0 bg-transparent px-0 text-xs font-medium shadow-none focus-visible:ring-0"
                onChange={(event) => setTargetPlace((event.target as HTMLSelectElement).value)}
              >
                <option value="">{copy.sidebar.footer.computer}</option>
                {hosts.map((host) => (
                  <option key={host.id} value={host.id}>
                    {host.name}
                  </option>
                ))}
              </Select>
            </div>
          </div>
        )}
        <div>
          <Label class="mb-1.5">{copy.common.name}</Label>
          <Input autoFocus placeholder={copy.dialogs.workspace.example} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        </div>
      </form>
    </Modal>
  );
}

interface ProjectDraft {
  name: string;
  workspaceId: string;
  instructions: string;
  folderPath: string | null;
  extraFolders: string[];
  allowedCommands: string[];
}

function saveProject(project: ProjectInfo | null, draft: ProjectDraft) {
  if (project) {
    return updateProject(project.id, draft);
  }

  const { workspaceId, name, instructions, folderPath, extraFolders } = draft;

  return createProject(workspaceId, name, instructions, folderPath, appMode.value, extraFolders);
}

interface NameFieldsProps {
  name: string;
  onName: (name: string) => void;
  workspaceId: string;
  onWorkspace: (workspaceId: string) => void;
}

/** The name, and the workspace it sits in. */
function NameFields({ name, onName, workspaceId, onWorkspace }: NameFieldsProps) {
  const workspaces = workspaceTree.value.workspaces.filter((workspace) => placeOf(workspace.id) === placeOf(workspaceId));

  return (
    <>
      <div>
        <Label class="mb-1.5">{copy.dialogs.project.name}</Label>
        <Input autoFocus placeholder={copy.dialogs.project.nameExample} value={name} onInput={(e) => onName((e.target as HTMLInputElement).value)} />
      </div>

      {workspaces.length > 1 && (
        <div>
          <Label class="mb-1.5">{copy.dialogs.project.workspace}</Label>
          <Select value={workspaceId} onChange={(e) => onWorkspace((e.target as HTMLSelectElement).value)}>
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.name}
              </option>
            ))}
          </Select>
        </div>
      )}
    </>
  );
}

/** What the dialog is editing, reset from the project each time it opens. */
function useProjectForm(open: boolean, project: ProjectInfo | null, workspaceId: string) {
  const [name, setName] = useState('');
  const [wsId, setWsId] = useState(workspaceId);
  const [instructions, setInstructions] = useState('');
  const { folders, setFolders, missing, setMissing, folderError, setFolderError, pick } = useProjectFolders((picked) => {
    if (!name.trim()) {
      setName(baseName(picked) ?? '');
    }
  });
  const folderPath = folders[0] ?? null;
  const [allowed, setAllowed] = useState<string[]>([]);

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
  }, [open, project, workspaceId, setFolders, setFolderError, setMissing]);

  return {
    name,
    setName,
    wsId,
    setWsId,
    instructions,
    setInstructions,
    folders,
    setFolders,
    folderPath,
    missing,
    folderError,
    pick,
    allowed,
    setAllowed
  };
}

function ProjectTarget({ hosts, target, onPick }: { hosts: Place[]; target: string | null; onPick: (id: string) => void }) {
  const words = copy.sidebar.footer;
  const capabilities = hosts.find((host) => host.id === target)?.capabilities ?? [];
  const hasLiveBrowser = capabilities.includes('livestreamBrowser');

  return (
    <div class="space-y-2.5">
      <div class="space-y-1.5">
        <Label>{words.runsOnLabel}</Label>
        <div class="grid grid-cols-2 gap-1 rounded-lg border bg-muted p-1">
          <button
            type="button"
            aria-pressed={!target}
            onClick={() => onPick('')}
            class={cn(
              'flex h-8 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-all',
              !target ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <Monitor size={14} />
            {words.localTarget}
          </button>
          <button
            type="button"
            aria-pressed={!!target}
            onClick={() => onPick(hosts[0].id)}
            class={cn(
              'flex h-8 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-all',
              target ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <Cloud size={14} />
            {words.cloudTarget}
          </button>
        </div>
      </div>
      {target && (
        <div class="enter space-y-2.5 rounded-lg border bg-sidebar p-3">
          <div class="space-y-1">
            <Label class="text-xs font-normal text-muted-foreground">{words.cloudHostLabel}</Label>
            <Select value={target} onChange={(event) => onPick(event.currentTarget.value)}>
              {hosts.map((host) => (
                <option key={host.id} value={host.id}>
                  {host.name}
                </option>
              ))}
            </Select>
          </div>
          <div class="flex flex-wrap gap-1.5">
            {hasLiveBrowser && (
              <span class="inline-flex items-center gap-1.5 rounded-full border bg-card px-2 py-0.5 text-[11px] font-medium text-success">
                <span class="size-1.5 rounded-full bg-success" />
                {words.cloudCapabilityLiveBrowser}
              </span>
            )}
            <span class="inline-flex items-center gap-1.5 rounded-full border bg-card px-2 py-0.5 text-[11px] text-muted-foreground">
              {words.cloudCapabilityNoScreen}
            </span>
          </div>
        </div>
      )}
    </div>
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
  const form = useProjectForm(open, project, workspaceId);
  const { name, setName, wsId, setWsId, instructions, setInstructions, folders, setFolders, folderPath, allowed, setAllowed } = form;
  const { missing, folderError, pick } = form;
  const [busy, setBusy] = useState(false);
  // A code project always works in a folder, so the folder is required and cannot be unlinked.
  const code = (project?.mode ?? appMode.value) === 'code';
  const hosts = places.value.filter((host) => workspaceTree.value.workspaces.some((workspace) => placeOf(workspace.id) === host.id));
  const target = placeOf(wsId);
  const isCloudWeb = renderSurface() === 'web' || !!target;
  const workspaces = workspaceTree.value.workspaces;
  const selectPlace = (id: string) => {
    if (id === (target ?? '')) {
      return;
    }

    setWsId(workspaces.find((workspace) => (placeOf(workspace.id) ?? '') === id)?.id ?? '');
    setFolders([]);
  };

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!wsId || !name.trim() || busy || (code && !folderPath)) {
      return;
    }

    setBusy(true);
    try {
      const draft = { name: name.trim(), workspaceId: wsId, instructions, folderPath, extraFolders: folders.slice(1), allowedCommands: allowed };
      // A refused save keeps the dialog open, so nothing typed is lost.
      if (await saveProject(project, draft)) {
        onOpenChange(false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={project ? copy.dialogs.project.settings : copy.dialogs.project.new}
      description={code ? copy.dialogs.project.codeDetail : copy.dialogs.project.workDetail}
    >
      <form onSubmit={submit} class="space-y-4">
        {!project && hosts.length > 0 && <ProjectTarget hosts={hosts} target={target} onPick={selectPlace} />}
        <NameFields name={name} onName={setName} workspaceId={wsId} onWorkspace={setWsId} />

        {isCloudWeb ? (
          code ? (
            <div class="space-y-1.5">
              <Label>{copy.dialogs.project.cloudCodeFolder}</Label>
              <Input
                placeholder={copy.dialogs.project.cloudCodePlaceholder}
                value={folderPath ?? ''}
                onInput={(event) => {
                  const next = (event.target as HTMLInputElement).value;
                  setFolders(next.trim() ? [next] : []);
                }}
              />
              <p class="text-xs text-muted-foreground">{copy.dialogs.project.cloudCodeHint}</p>
            </div>
          ) : (
            <p class="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">{copy.dialogs.project.cloudWorkNote}</p>
          )
        ) : (
          <FolderField isCode={code} folders={folders} missing={missing} error={folderError} onFolders={setFolders} onPick={(at) => void pick(at)} />
        )}

        {project && allowed.length > 0 && <AllowedCommands allowed={allowed} onAllowed={setAllowed} />}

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
          <Button type="submit" disabled={busy || !wsId || !name.trim() || (code && !folderPath)}>
            {project ? copy.common.saveChanges : copy.dialogs.project.create}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
