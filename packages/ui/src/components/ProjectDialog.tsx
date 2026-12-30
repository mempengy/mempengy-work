import { Check, ChevronDown, Cloud, GitBranch, Loader2, Monitor, Search } from 'lucide-react';
import type { GitCredentialInfo, GitCredentialsView, GitRemoteRepo } from '@mempengy/shared/ipc/settings';
import type { Place } from '@mempengy/shared/places';
import { places, placeOf } from '../state/library';
import { hasRepositoryProjects } from '../state/project-source';
import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import type { ProjectInfo } from '@mempengy/shared/ipc';
import { appMode, baseName, createProject, sourceOf, updateProject, workspaceTree } from '@/state';
import { Modal } from './ui/dialog';
import { Button } from './ui/button';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from './ui/command';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './ui/menu';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Select } from './ui/select';
import { Textarea } from './ui/textarea';
import { api, apiAtPlace } from '@/api';
import { copy } from '@mempengy/themes/active';
import { renderSurface } from '../surface';
import { useProjectFolders, FolderField, AllowedCommands } from './project-folders';
import { GitAuthModal, type GitProviderKind } from './git/GitAuthModal';
import { matchCredentialForSource, onGitCredentialEvent, parseGitSourceUrl } from './git/git-events';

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
        <Label className="mb-1.5">{copy.dialogs.project.name}</Label>
        <Input autoFocus placeholder={copy.dialogs.project.nameExample} value={name} onChange={(e) => onName((e.target as HTMLInputElement).value)} />
      </div>

      {workspaces.length > 1 && (
        <div>
          <Label className="mb-1.5">{copy.dialogs.project.workspace}</Label>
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
    <div className="space-y-1.5">
      <Label>{words.runsOnLabel}</Label>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="outline" size="sm" className="h-9 w-full justify-start gap-2 rounded-md border bg-background px-3 text-xs font-medium shadow-none">
            {selectedHost ? <Cloud size={14} className="shrink-0 text-primary" /> : <Monitor size={14} className="shrink-0 text-primary" />}
            <span className="min-w-0 flex-1 truncate text-left">{currentLabel}</span>
            <ChevronDown size={13} className="shrink-0 text-muted-foreground" />
          </Button>
        </MenuTrigger>
        <MenuContent align="start" className="w-[var(--radix-dropdown-menu-trigger-width)]">
          <MenuItem onSelect={() => onPick('')}>
            <Monitor size={13} className="shrink-0 text-muted-foreground" />
            <span className="flex-1 truncate">{words.computer}</span>
            {currentId === '' && <Check size={14} className="shrink-0 text-primary" />}
          </MenuItem>
          {hosts.map((host) => (
            <MenuItem key={host.id} onSelect={() => onPick(host.id)}>
              <Cloud size={13} className="shrink-0 text-muted-foreground" />
              <span className="flex-1 truncate">{host.name}</span>
              {currentId === host.id && <Check size={14} className="shrink-0 text-primary" />}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    </div>
  );
}

interface CloudSourceProps {
  placeId: string | null;
  source: string | null;
  /** The host has no folders to choose from: only a repository's address will do. */
  isRepository: boolean;
  onSource: (source: string) => void;
  onPickRepo: (repo: GitRemoteRepo) => void;
  onBrowse: () => void;
  onBlockedChange: (isBlocked: boolean) => void;
}

function guessKindForHost(host: string): GitProviderKind {
  if (host === 'github.com' || host.includes('github')) {
    return 'github';
  }

  if (host === 'gitlab.com' || host.includes('gitlab')) {
    return 'gitlab';
  }

  return 'password';
}

/** What a code project on a server works on, with live Git credential matching and repo browsing. */
function CloudSource({ placeId, source, isRepository, onSource, onPickRepo, onBrowse, onBlockedChange }: CloudSourceProps) {
  const words = copy.dialogs.project;
  const inputId = useId();
  const [gitView, setGitView] = useState<GitCredentialsView | null>(null);
  const [isPickerOpen, setPickerOpen] = useState(false);
  const [repos, setRepos] = useState<GitRemoteRepo[]>([]);
  const [isLoadingRepos, setLoadingRepos] = useState(false);
  const [authModal, setAuthModal] = useState<{ open: boolean; kind: GitProviderKind; host?: string; reconnect?: GitCredentialInfo | null }>({
    open: false,
    kind: 'github'
  });

  const loadGitView = useCallback(async () => {
    try {
      setGitView(await apiAtPlace(placeId).gitCredentials.list());
    } catch {
      setGitView(null);
    }
  }, [placeId]);

  useEffect(() => {
    if (!isRepository) {
      return;
    }

    void loadGitView();

    return onGitCredentialEvent(placeId, { onChanged: () => void loadGitView() });
  }, [isRepository, placeId, loadGitView]);

  const browsableCred =
    gitView?.credentials.find((credential) => !credential.needsSignIn && (credential.kind === 'github' || credential.kind === 'gitlab')) ?? null;

  useEffect(() => {
    if (!isPickerOpen || !browsableCred) {
      return;
    }

    setLoadingRepos(true);
    void apiAtPlace(placeId)
      .gitCredentials.listRepos(browsableCred.id)
      .then(setRepos, () => setRepos([]))
      .finally(() => setLoadingRepos(false));
  }, [isPickerOpen, browsableCred?.id, placeId]);

  const parsed = isRepository && source ? parseGitSourceUrl(source) : null;
  const isBlockedHost = Boolean(parsed && gitView && gitView.allowedHosts.length > 0 && !gitView.allowedHosts.includes(parsed.host));
  const match = parsed && gitView ? matchCredentialForSource(gitView.credentials, parsed) : { matched: null, expiredMatch: null };

  useEffect(() => {
    onBlockedChange(isBlockedHost);
  }, [isBlockedHost, onBlockedChange]);

  const scopeLabel = (credential: GitCredentialInfo) =>
    credential.pathPrefix ? `${credential.host}/${credential.pathPrefix.replace(/\/+$/, '')}/*` : credential.host;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={inputId}>{isRepository ? words.repository : words.cloudCodeFolder}</Label>
        {isRepository && browsableCred && (
          <Popover open={isPickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger asChild>
              <button type="button" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                <Search size={11} />
                {words.browseRepos}
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-1">
              <Command>
                <CommandInput placeholder={words.browseRepos} />
                <CommandList className="max-h-60">
                  {isLoadingRepos ? (
                    <div className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground">
                      <Loader2 size={13} className="animate-spin" />
                      {words.loadingRepos}
                    </div>
                  ) : (
                    <>
                      <CommandEmpty>{words.noReposFound}</CommandEmpty>
                      {repos.map((repo) => (
                        <CommandItem
                          key={repo.id}
                          value={`${repo.fullName} ${repo.language ?? ''}`}
                          onSelect={() => {
                            onPickRepo(repo);
                            setPickerOpen(false);
                          }}
                        >
                          <GitBranch size={12} className="shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate text-xs">{repo.fullName}</span>
                          {repo.language && <span className="shrink-0 text-[11px] text-muted-foreground">{repo.language}</span>}
                        </CommandItem>
                      ))}
                    </>
                  )}
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        )}
      </div>

      <div className="flex items-center gap-2">
        <Input
          id={inputId}
          placeholder={isRepository ? words.repositoryPlaceholder : words.cloudCodePlaceholder}
          value={source ?? ''}
          onChange={(event) => onSource((event.target as HTMLInputElement).value)}
        />
        {!isRepository && (
          <Button type="button" variant="outline" onClick={onBrowse}>
            {words.browseComputer}
          </Button>
        )}
      </div>

      {isRepository && parsed && gitView ? (
        isBlockedHost ? (
          <div className="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
            {words.repoAuthBlocked(gitView.allowedHosts.join(', '))}
          </div>
        ) : match.matched ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/35 bg-success/10 px-3 py-2 text-xs">
            <span className="text-success">{words.repoAuthMatched(match.matched.label, scopeLabel(match.matched))}</span>
            <button
              type="button"
              className="font-medium text-foreground hover:underline"
              onClick={() => setAuthModal({ open: true, kind: match.matched!.kind, host: match.matched!.host, reconnect: match.matched })}
            >
              {words.changeConnection}
            </button>
          </div>
        ) : match.expiredMatch ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
            <span className="text-warning">{words.repoAuthExpired(match.expiredMatch.label)}</span>
            <Button
              type="button"
              size="xs"
              onClick={() => setAuthModal({ open: true, kind: match.expiredMatch!.kind, host: match.expiredMatch!.host, reconnect: match.expiredMatch })}
            >
              {words.reconnect}
            </Button>
          </div>
        ) : gitView.canAdd ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-xs">
            <span className="text-muted-foreground">{words.repoAuthPublicHint(parsed.host)}</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setAuthModal({ open: true, kind: guessKindForHost(parsed.host), host: parsed.host, reconnect: null })}
            >
              {words.connectHost(parsed.host)}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{words.repositoryHint}</p>
        )
      ) : (
        <p className="text-xs text-muted-foreground">{isRepository ? words.repositoryHint : words.cloudCodeHint}</p>
      )}

      {isRepository && (
        <GitAuthModal
          open={authModal.open}
          onOpenChange={(open) => setAuthModal((prev) => ({ ...prev, open }))}
          placeId={placeId}
          initialKind={authModal.kind}
          initialHost={authModal.host}
          reconnectCredential={authModal.reconnect}
          allowedHosts={gitView?.allowedHosts}
          gitlabRedirectUri={gitView?.gitlabRedirectUri}
          isApprovalRequired={gitView?.isApprovalRequired}
          onConnected={() => void loadGitView()}
        />
      )}
    </div>
  );
}

function CloudWorkNote({ host }: { host: Place | undefined }) {
  return (
    <p className="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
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
  const [isHostBlocked, setHostBlocked] = useState(false);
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

  const submit = async (e: FormEvent) => {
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
      <form onSubmit={submit} className="space-y-4">
        <NameFields name={name} onName={setName} workspaceId={wsId} onWorkspace={setWsId} />
        {!project && hosts.length > 0 && <ProjectTarget hosts={hosts} target={target} onPick={selectPlace} />}

        {isCloudWeb ? (
          code ? (
            <CloudSource
              placeId={target}
              source={folderPath}
              isRepository={isRepository}
              onSource={(next) => setFolders(next.trim() ? [next] : [])}
              onPickRepo={(repo) => {
                setFolders([repo.cloneUrl]);
                if (!name.trim()) {
                  setName(repo.name);
                }
              }}
              onBrowse={() => undefined}
              onBlockedChange={setHostBlocked}
            />
          ) : (
            <CloudWorkNote host={hosts.find((host) => host.id === target)} />
          )
        ) : (
          <FolderField isCode={code} folders={folders} missing={missing} error={folderError} onFolders={setFolders} onPick={(at) => void pick(at)} />
        )}

        {project && allowed.length > 0 && <AllowedCommands allowed={allowed} onAllowed={setAllowed} />}

        <div>
          <Label className="mb-1.5">{copy.dialogs.project.instructions}</Label>
          <Textarea
            className="h-28"
            placeholder={copy.dialogs.project.instructionsExample}
            value={instructions}
            onChange={(e) => setInstructions((e.target as HTMLTextAreaElement).value)}
          />
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {copy.common.cancel}
          </Button>
          <Button type="submit" disabled={busy || isHostBlocked || !wsId || !name.trim() || (code && !folderPath)}>
            {project ? copy.common.saveChanges : copy.dialogs.project.create}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
