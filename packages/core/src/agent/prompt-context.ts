import type { RunOptions } from '@mempengy/shared/events';
import { instructionBlock, readProject, MAX_INSTRUCTIONS } from '../instructions';
import { repoMap } from '../repo-map';
import { folderNote } from './prompts';

/** The map of the chat's folders, kept in `pinned` for the thread so new subfolders mid-chat never bust the prompt cache. */
export async function pinnedRepoMap(pinned: Map<string, string>, options: RunOptions): Promise<string> {
  const added = options.folders ?? [];
  const mapKey = `${options.threadId}\0${[options.workspace, ...added].join('\0')}`;
  const kept = pinned.get(mapKey);
  if (kept !== undefined) {
    return kept;
  }

  const maps = await Promise.all(
    [options.workspace, ...added].map(async (dir) => {
      const text = await repoMap(dir);

      return text && added.length ? `Folder ${dir}:\n${text}` : text;
    })
  );
  const map = maps.filter(Boolean).join('\n\n');
  pinned.set(mapKey, map);

  return map;
}

/** Everything about the user and the project that goes into the prompt after the agent's own words. */
export function promptContext(options: RunOptions, parts: { profile: string; standing: string; map: string; aboutUser: string }): string {
  const added = options.folders ?? [];
  // The main folder's instructions come first; together the folders' files stay within one file's limit.
  const folderDocs = added.flatMap((dir) => {
    const content = readProject(dir)?.content;

    return content ? [`## From ${dir}\n${content}`] : [];
  });
  const projectNotes = [readProject(options.workspace)?.content, ...folderDocs].filter(Boolean).join('\n\n').slice(0, MAX_INSTRUCTIONS);

  return [
    parts.profile,
    instructionBlock(parts.standing, [options.instructions, projectNotes].filter(Boolean).join('\n\n')),
    folderNote(options.workspace, added, options.missingFolders ?? [], !!options.readOnlyFolders),
    parts.map,
    parts.aboutUser,
    options.promptExtra
  ]
    .filter(Boolean)
    .join('\n\n');
}
