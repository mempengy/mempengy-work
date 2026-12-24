import { Check, ChevronDown, Folder, FolderPlus } from 'lucide-preact';
import { activeWorkspaceId, addCodeProjectFromFolder, appMode, baseName, draftFolderPath, moveThread, setDraftProject, workspaceTree } from '@/state';
import { cn } from '@/lib/utils';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu';
import { copy } from '../../../../themes/active';
import { usePaneProject } from '@/pane-context';

/** The picker's label while the chat has no project yet. */
function unsavedProjectLabel(pendingFolder: string | null | undefined): string {
  if (pendingFolder) {
    return copy.chat.empty.newProject(baseName(pendingFolder));
  }

  return appMode.value === 'code' ? copy.chat.empty.chooseFolder : copy.chat.empty.noProject;
}

/** What the picker's button shows: the project, and its folders when they say more than its name. */
function PickedProject({ project, pendingFolder }: { project: ReturnType<typeof usePaneProject>; pendingFolder: string | null | undefined }) {
  return (
    <>
      <Folder size={12} class={cn(project?.folderPath || pendingFolder ? 'text-primary' : 'text-muted-foreground')} />
      <span class="max-w-[220px] truncate font-medium">{project ? project.name : unsavedProjectLabel(pendingFolder)}</span>
      {project?.folderPath && (baseName(project.folderPath) !== project.name || project.extraFolders.length > 0) && (
        <span class="text-muted-foreground">
          ({baseName(project.folderPath)}
          {project.extraFolders.length > 0 && ` +${project.extraFolders.length}`})
        </span>
      )}
      <ChevronDown size={12} class="text-muted-foreground" />
    </>
  );
}

/** The project a new chat works in, and the menu to change it. */
export function ProjectPicker({ id }: { id: string | null }) {
  const project = usePaneProject();
  const pendingFolder = id === null ? draftFolderPath.value : null;
  const tree = workspaceTree.value;
  const wsId = activeWorkspaceId.value ?? tree.workspaces[0]?.id;
  const wsProjects = wsId ? tree.projects.filter((project) => project.workspaceId === wsId) : tree.projects;
  const pickProject = (pid: string | null) => (id === null ? void setDraftProject(pid) : void moveThread(id, pid));

  return (
    <Menu>
      <MenuTrigger asChild>
        <button class="flex items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-xs text-foreground shadow-card transition-colors hover:bg-accent">
          <PickedProject project={project} pendingFolder={pendingFolder} />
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
            {project?.id === proj.id && <Check size={13} class="text-primary" />}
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
            {!project && <Check size={13} class="text-primary" />}
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}
