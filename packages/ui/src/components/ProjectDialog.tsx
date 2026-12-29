import { Check, ChevronDown, Cloud, Monitor } from 'lucide-preact';
import type { Place } from '@mempengy/shared/places';
import { places, placeOf } from '../state/library';
import { hasRepositoryProjects } from '../state/project-source';
import { useEffect, useId, useState } from 'preact/hooks';
import type { ProjectInfo } from '@mempengy/shared/ipc';
import { appMode, baseName, createProject, sourceOf, updateProject, workspaceTree } from '@/state';
import { Modal } from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './ui/menu';
import { Select } from './ui/select';
import { Textarea } from './ui/textarea';
import { api } from '@/api';
import { chooseComputerFolder } from '../state/computer-folders';
import { copy } from '@mempengy/themes/active';
import { renderSurface } from '../surface';
import { useProjectFolders, FolderField, AllowedCommands } from './project-folders';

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
    setFolders(project ? [sourceOf(project), ...project.extraFolders].filter((source) => source !== null) : []);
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
  const selectedHost = target ? hosts.find((host) => host.id === target) : null;
  const currentId = target ?? '';
  const currentLabel = selectedHost?.name ?? words.computer;

  return (
    <div class="space-y-1.5">
      <Label>{words.runsOnLabel}</Label>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="outline" size="sm" class="h-9 w-full justify-start gap-2 rounded-md border bg-background px-3 text-xs font-medium shadow-none">
            {selectedHost ? <Cloud size={14} class="shrink-0 text-primary" /> : <Monitor size={14} class="shrink-0 text-primary" />}
            <span class="min-w-0 flex-1 truncate text-left">{currentLabel}</span>
            <ChevronDown size={13} class="shrink-0 text-muted-foreground" />
          </Button>
        </MenuTrigger>
        <MenuContent align="start" class="w-[var(--radix-dropdown-menu-trigger-width)]">
          <MenuItem onSelect={() => onPick('')}>
            <Monitor size={13} class="shrink-0 text-muted-foreground" />
            <span class="flex-1 truncate">{words.computer}</span>
            {currentId === '' && <Check size={14} class="shrink-0 text-primary" />}
          </MenuItem>
          {hosts.map((host) => (
            <MenuItem key={host.id} onSelect={() => onPick(host.id)}>
              <Cloud size={13} class="shrink-0 text-muted-foreground" />
              <span class="flex-1 truncate">{host.name}</span>
              {currentId === host.id && <Check size={14} class="shrink-0 text-primary" />}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    </div>
  );
}

interface CloudSourceProps {
  source: string | null;
  /** The host has no folders to choose from: only a repository's address will do. */
  isRepository: boolean;
  onSource: (source: string) => void;
  onBrowse: () => void;
}

/** What a code project on a server works on. */
function CloudSource({ source, isRepository, onSource, onBrowse }: CloudSourceProps) {
  const words = copy.dialogs.project;
  const inputId = useId();

  return (
    <div class="space-y-1.5">
      <Label htmlFor={inputId}>{isRepository ? words.repository : words.cloudCodeFolder}</Label>
      <div class="flex items-center gap-2">
        <Input
          id={inputId}
          placeholder={isRepository ? words.repositoryPlaceholder : words.cloudCodePlaceholder}
          value={source ?? ''}
          onInput={(event) => onSource((event.target as HTMLInputElement).value)}
        />
        {!isRepository && (
          <Button type="button" variant="outline" onClick={onBrowse}>
            {words.browseComputer}
          </Button>
        )}
      </div>
      <p class="text-xs text-muted-foreground">{isRepository ? words.repositoryHint : words.cloudCodeHint}</p>
    </div>
  );
}

function CloudWorkNote({ host }: { host: Place | undefined }) {
  return (
    <p class="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      {host ? copy.sidebar.footer.cloudProjectNote(host.name, host.capabilities.includes('livestreamBrowser')) : copy.dialogs.project.cloudWorkNote}
    </p>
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
  const isRepository = hasRepositoryProjects(target);
  const codeDetail = isRepository ? copy.dialogs.project.repositoryDetail : copy.dialogs.project.codeDetail;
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
      description={code ? codeDetail : copy.dialogs.project.workDetail}
    >
      <form onSubmit={submit} class="space-y-4">
        <NameFields name={name} onName={setName} workspaceId={wsId} onWorkspace={setWsId} />
        {!project && hosts.length > 0 && <ProjectTarget hosts={hosts} target={target} onPick={selectPlace} />}

        {isCloudWeb ? (
          code ? (
            <CloudSource
              source={folderPath}
              isRepository={isRepository}
              onSource={(next) => setFolders(next.trim() ? [next] : [])}
              onBrowse={() => void chooseComputerFolder(wsId).then((chosen) => chosen && setFolders([chosen, ...folders.slice(1)]))}
            />
          ) : (
            <CloudWorkNote host={hosts.find((host) => host.id === target)} />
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
