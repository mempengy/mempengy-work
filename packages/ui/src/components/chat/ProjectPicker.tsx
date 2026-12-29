import { placeOf } from '../../state/library';
import { Check, ChevronDown, Folder, FolderPlus } from 'lucide-preact';
import { addCodeProjectFromFolder, baseName, fullTree, moveThread, setDraftProject, sourceName, sourceOf } from '@/state';
import { draftPlace } from '../../state/drafts';
import { cn } from '@/lib/utils';
import { renderSurface } from '@/surface';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu';
import { copy } from '@mempengy/themes/active';
import { usePaneMode, usePaneNewChat, usePaneProject } from '@/pane-context';

/** The picker's label while the chat has no project yet. */
function useUnsavedProjectLabel(pendingFolder: string | null | undefined): string {
  const mode = usePaneMode();
  if (pendingFolder) {
    return copy.chat.empty.newProject(baseName(pendingFolder));
  }

  return mode === 'code' ? copy.chat.empty.chooseFolder : copy.chat.empty.noProject;
}

/** What the picker's button shows: the project, and its folders when they say more than its name. */
function PickedProject({ project, pendingFolder }: { project: ReturnType<typeof usePaneProject>; pendingFolder: string | null | undefined }) {
  const unsavedLabel = useUnsavedProjectLabel(pendingFolder);
  const name = sourceName(project);

  return (
    <>
      <Folder size={12} class={cn(sourceOf(project) || pendingFolder ? 'text-primary' : 'text-muted-foreground')} />
      <span class="max-w-[220px] truncate font-medium">{project ? project.name : unsavedLabel}</span>
      {project && name && (name !== project.name || project.extraFolders.length > 0) && (
        <span class="text-muted-foreground">
          ({name}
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
  const mode = usePaneMode();
  const newChat = usePaneNewChat();
  const pendingFolder = id === null ? newChat.folderPath : null;
  const { projects } = fullTree.value;
  const activePlace = id ? placeOf(id) : draftPlace(newChat);
  const wsProjects = projects.filter((candidate) => candidate.mode === mode && placeOf(candidate.id) === activePlace);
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
            <Folder size={13} class={cn(sourceOf(proj) ? 'text-primary' : 'text-muted-foreground')} />
            <span class="flex-1 truncate">{proj.name}</span>
            {project?.id === proj.id && <Check size={13} class="text-primary" />}
          </MenuItem>
        ))}
        {mode === 'code' ? (
          renderSurface() !== 'web' &&
          !activePlace && (
            <>
              <MenuSeparator />
              <MenuItem onSelect={() => void addCodeProjectFromFolder()}>
                <FolderPlus size={13} class="text-muted-foreground" />
                <span class="flex-1 truncate">{copy.chat.empty.addFolder}</span>
              </MenuItem>
            </>
          )
        ) : (
          <>
            <MenuSeparator />
            <MenuItem onSelect={() => pickProject(null)}>
              <span class="flex-1 truncate">{copy.chat.empty.noProject}</span>
              {!project && <Check size={13} class="text-primary" />}
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}
