import { Check, ChevronDown, Folder, FolderPlus } from 'lucide-preact';
import {
  activeProject,
  activeWorkspaceId,
  addCodeProjectFromFolder,
  appMode,
  baseName,
  draftFolderPath,
  moveThread,
  setDraftProject,
  workspaceTree
} from '@/state';
import { cn } from '@/lib/utils';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu';
import { copy } from '../../../../themes/active';

/** The project a new chat works in, and the menu to change it. */
export function ProjectPicker({ id }: { id: string | null }) {
  const p = activeProject();
  const pendingFolder = id === null ? draftFolderPath.value : null;
  const tree = workspaceTree.value;
  const wsId = activeWorkspaceId.value ?? tree.workspaces[0]?.id;
  const wsProjects = wsId ? tree.projects.filter((x) => x.workspaceId === wsId) : tree.projects;
  const pickProject = (pid: string | null) => (id === null ? void setDraftProject(pid) : void moveThread(id, pid));

  return (
    <Menu>
      <MenuTrigger asChild>
        <button class="flex items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-xs text-foreground shadow-card transition-colors hover:bg-accent">
          <Folder size={12} class={cn(p?.folderPath || pendingFolder ? 'text-primary' : 'text-muted-foreground')} />
          <span class="max-w-[220px] truncate font-medium">
            {p
              ? p.name
              : pendingFolder
                ? copy.chat.empty.newProject(baseName(pendingFolder))
                : appMode.value === 'code'
                  ? copy.chat.empty.chooseFolder
                  : copy.chat.empty.noProject}
          </span>
          {p?.folderPath && (baseName(p.folderPath) !== p.name || p.extraFolders.length > 0) && (
            <span class="text-muted-foreground">
              ({baseName(p.folderPath)}
              {p.extraFolders.length > 0 && ` +${p.extraFolders.length}`})
            </span>
          )}
          <ChevronDown size={12} class="text-muted-foreground" />
        </button>
      </MenuTrigger>
      <MenuContent align="start" class="w-60">
        <MenuLabel>{copy.chat.empty.project}</MenuLabel>
        {pendingFolder && (
          <MenuItem disabled>
            <Folder size={13} class="text-primary" />
            <span class="flex-1 truncate">{copy.chat.empty.newProject(baseName(pendingFolder))}</span>
            <Check size={13} class="text-primary" />
          </MenuItem>
        )}
        {wsProjects.map((proj) => (
          <MenuItem key={proj.id} onSelect={() => pickProject(proj.id)}>
            <Folder size={13} class={cn(proj.folderPath ? 'text-primary' : 'text-muted-foreground')} />
            <span class="flex-1 truncate">{proj.name}</span>
            {p?.id === proj.id && <Check size={13} class="text-primary" />}
          </MenuItem>
        ))}
        <MenuSeparator />
        {appMode.value === 'code' ? (
          <MenuItem onSelect={() => void addCodeProjectFromFolder()}>
            <FolderPlus size={13} class="text-muted-foreground" />
            <span class="flex-1 truncate">{copy.chat.empty.addFolder}</span>
          </MenuItem>
        ) : (
          <MenuItem onSelect={() => pickProject(null)}>
            <span class="flex-1 truncate">{copy.chat.empty.noProject}</span>
            {!p && <Check size={13} class="text-primary" />}
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}
