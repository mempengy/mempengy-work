// Tools that open the project's files themselves, on the machine this process runs on, and not through the chat's workspace.
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { FeatureManifest } from '@mempengy/shared/contrib';
import type { ToolConfig } from './tool-helpers';

type ToolFunction = (input: unknown, runManager: unknown, config: ToolConfig) => unknown;

const NOT_HERE =
  "Error: this tool cannot reach the project's files, which are on another computer. Use the file, search and shell tools instead: they run where the files are.";

/** The names of the tools that need the files on this machine. */
export function toolsThatNeedFilesHere(manifests: readonly FeatureManifest[]): ReadonlySet<string> {
  return new Set(['propose_instructions', ...manifests.filter((manifest) => manifest.needsFilesHere).flatMap((manifest) => Object.keys(manifest.tools ?? {}))]);
}

/**
 * Keeps those tools to folders that are on this machine and the user's. A chat's folder on someone's own computer is a path that they
 * chose: the same path here may be the server's private data or another user's project.
 */
export function createFilesHereGuard(names: ReadonlySet<string>, isHere: (folder: string, chatId: string | undefined) => boolean) {
  const guarded = new WeakSet<object>();

  return <Tool extends StructuredToolInterface>(tools: Tool[]): Tool[] => {
    for (const tool of tools) {
      if (!names.has(tool.name) || guarded.has(tool)) {
        continue;
      }

      guarded.add(tool);
      const holder = tool as unknown as { func: ToolFunction };
      const run = holder.func;
      holder.func = function guardedRun(this: unknown, input, runManager, config) {
        const { workspace, folders = [], thread_id: chatId } = config?.configurable ?? {};
        const areAllHere = [workspace, ...folders].every((folder) => !folder || isHere(folder, chatId));

        return areAllHere ? run.call(this, input, runManager, config) : NOT_HERE;
      };
    }

    return tools;
  };
}
