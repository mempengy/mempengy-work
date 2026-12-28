import { posix } from 'node:path';
import { tool } from 'langchain';
import { z } from 'zod';
import { formatOf, OUTPUTS_FOLDER, textOfFile, titleOf } from '../../outputs-sync';
import { rootFor } from '../roots';
import { safe, workspaceOf, type ToolConfig } from './tool-helpers';
import type { ArtifactSession } from './artifact-session';

/** Reads a file of the chat's computer. The tool resolves and checks the path first. */
export type ReadComputerFile = (absolutePath: string) => Promise<Uint8Array>;

/** The path on the computer: below the main folder for a relative one, and inside a folder of the chat for an absolute one. */
export function publishedPathOf(config: ToolConfig, given: string): { absolute: string; relative: string } {
  const workspace = workspaceOf(config);
  const { root, path } = rootFor(workspace, config.configurable?.folders ?? [], given);
  if (!root) {
    throw new Error('No folder is open.');
  }

  const absolute = posix.resolve(root, path.replace(/^\/+/, ''));
  const relative = posix.relative(root, absolute);
  if (!relative || relative.startsWith('..') || posix.isAbsolute(relative)) {
    throw new Error('That path is outside the folders you are working in.');
  }

  return { absolute, relative: relative.startsWith(`${OUTPUTS_FOLDER}/`) ? relative.slice(OUTPUTS_FOLDER.length + 1) : relative };
}

/** Keeps one file of the chat's computer as an artifact, from anywhere in the chat's folders. */
export function artifactPublishTool(session: ArtifactSession, read: ReadComputerFile) {
  const { store, taskOf } = session;

  return tool(
    safe(async ({ path, title }, config) => {
      const place = publishedPathOf(config, path);
      const bytes = await read(place.absolute);
      const name = title?.trim() || titleOf(place.relative);
      const artifact = await store.createFile(taskOf(config), name, { format: formatOf(place.relative), bytes, markdown: textOfFile(bytes) });

      return `Kept ${place.relative} as file #${artifact.id} "${artifact.title}" (version ${artifact.version}). The user finds it among the chat's files.`;
    }),
    {
      name: 'publish_file',
      description:
        'Keep a file from the computer as one of the chat\u2019s files, which the user can open and download. Use it for a file made outside the outputs folder, or when you want it kept right away. Files in the outputs folder are kept when a turn ends without this. Publishing a path again stores a new version. An empty file, or one over 30 MB, is refused.',
      schema: z.object({
        path: z.string().describe('The file: relative to your main folder, or the absolute path of a file in one of your added folders.'),
        title: z.string().optional().describe('A name for it; by default its path without the extension.')
      })
    }
  );
}
