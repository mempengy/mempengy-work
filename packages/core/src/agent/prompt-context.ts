import type { RunOptions } from '@mempengy/shared/events';
import { instructionBlock, MAX_INSTRUCTIONS } from '../instructions';
import type { WorkspaceContext } from '../workspace';
import { folderNote } from './prompts';

/** The map of the chat's folders, kept in `pinned` for the thread so new subfolders mid-chat never bust the prompt cache. */
export async function pinnedRepoMap(pinned: Map<string, string>, options: RunOptions, context: WorkspaceContext): Promise<string> {
  const added = options.folders ?? [];
  const mapKey = `${options.threadId}\0${[options.workspace, ...added].join('\0')}`;
  const kept = pinned.get(mapKey);
  if (kept !== undefined) {
    return kept;
  }

  const maps = await Promise.all(
    [options.workspace, ...added].map(async (dir) => {
      const text = await context.repoMap(dir);

      return text && added.length ? `Folder ${dir}:\n${text}` : text;
    })
  );
  const map = maps.filter(Boolean).join('\n\n');
  pinned.set(mapKey, map);

  return map;
}

/** The project's own instructions: the main folder's file first, then each added folder's, within the limit one file has. */
export async function projectNotesOf(context: WorkspaceContext, options: RunOptions): Promise<string> {
  const added = options.folders ?? [];
  const main = await context.projectNotes(options.workspace);
  const addedNotes = await Promise.all(added.map((dir) => context.projectNotes(dir)));
  const folderDocs = added.flatMap((dir, i) => (addedNotes[i] ? [`## From ${dir}\n${addedNotes[i]}`] : []));

  return [main, ...folderDocs].filter(Boolean).join('\n\n').slice(0, MAX_INSTRUCTIONS);
}

/** Everything about the user and the project that goes into the prompt after the agent's own words. */
export function promptContext(options: RunOptions, parts: { profile: string; standing: string; map: string; aboutUser: string; projectNotes: string }): string {
  const added = options.folders ?? [];

  return [
    parts.profile,
    instructionBlock(parts.standing, [options.instructions, parts.projectNotes].filter(Boolean).join('\n\n')),
    folderNote(options.workspace, added, options.missingFolders ?? [], !!options.readOnlyFolders),
    parts.map,
    parts.aboutUser,
    options.promptExtra
  ]
    .filter(Boolean)
    .join('\n\n');
}
