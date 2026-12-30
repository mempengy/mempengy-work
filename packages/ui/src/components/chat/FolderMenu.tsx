import { placeOf } from '../../state/library';
import { Folder } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/api';
import { baseName, pickProjectFolder, updateProject } from '@/state';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from '../ui/menu';
import type { FolderDetails, ProjectInfo, ProjectPatch } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import { usePaneProject } from '@/pane-context';
import { renderSurface } from '../../surface';

/** Picks a folder and makes it the project's main one, or adds it to the project's further folders. */
async function pickInto(project: ProjectInfo, patchWith: (folder: string) => ProjectPatch) {
  const folder = await pickProjectFolder();
  if (folder) {
    await updateProject(project.id, patchWith(folder));
  }
}

function useFolderDetails(threadId: string, folder: string) {
  const [details, setDetails] = useState<FolderDetails | null>(null);
  useEffect(() => {
    let isStale = false;
    api.folder.details(threadId).then(
      (next) => !isStale && setDetails(next),
      () => {}
    );

    return () => void (isStale = true);
  }, [threadId, folder]);

  return details;
}

interface FolderMenuProps {
  threadId: string;
  folder: string;
  isRunning: boolean;
  rowClass: string;
}

/** The working folder's row: a menu of what can be done with the folder. */
export function FolderMenu({ threadId, folder, isRunning, rowClass }: FolderMenuProps) {
  const details = useFolderDetails(threadId, folder);
  const project = usePaneProject();
  const words = copy.chat.folderMenu;
  const isWeb = renderSurface() === 'web' || !!placeOf(threadId);
  // A worker's folder is its worktree, not the project's: changing the project from there would not move it.
  const canEditFolders = !isWeb && !!project && project.folderPath === folder;
  const url = details?.repositoryUrl;

  return (
    <Menu>
      <MenuTrigger asChild>
        <button type="button" className={`${rowClass} transition-colors hover:bg-accent data-[state=open]:bg-accent`}>
          <Folder size={15} className="shrink-0 text-muted-foreground" />
          <span className="max-w-[50%] shrink-0 truncate">{baseName(folder)}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{folder}</span>
        </button>
      </MenuTrigger>
      <MenuContent align="start" className="w-64">
        {!isWeb && <MenuItem onSelect={() => void api.folder.reveal(threadId)}>{words.reveal}</MenuItem>}
        {url && (
          <MenuItem onSelect={() => (isWeb ? window.open(url, '_blank', 'noopener,noreferrer') : void api.folder.openRepository(threadId))}>
            {new URL(url).hostname === 'github.com' ? words.openOnGitHub : words.openRepository}
          </MenuItem>
        )}
        {(!isWeb || url) && <MenuSeparator />}
        <MenuItem onSelect={() => void navigator.clipboard.writeText(folder)}>{words.copyPath}</MenuItem>
        {canEditFolders && (
          <>
            <MenuItem disabled={isRunning} onSelect={() => void pickInto(project, (picked) => ({ folderPath: picked }))}>
              {words.change}
            </MenuItem>
            <MenuItem disabled={isRunning} onSelect={() => void pickInto(project, (picked) => ({ extraFolders: [...project.extraFolders, picked] }))}>
              {words.add}
            </MenuItem>
          </>
        )}
        {!isWeb && !!details?.apps.length && (
          <>
            <MenuSeparator />
            <MenuSub>
              <MenuSubTrigger>{words.openIn}</MenuSubTrigger>
              <MenuSubContent>
                {details.apps.map((app) => (
                  <MenuItem key={app.id} onSelect={() => void api.folder.openIn(threadId, app.id)}>
                    {app.label}
                  </MenuItem>
                ))}
              </MenuSubContent>
            </MenuSub>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}
