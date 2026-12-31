import { errorMessage } from '@mempengy/shared/errors';

/** What a tool call is given besides its arguments: the chat and folder it runs for, and the id of the call. */
export interface ToolConfig {
  configurable?: { thread_id?: string; workspace?: string; folders?: string[]; readOnlyFolders?: boolean; model?: string };
  toolCall?: { id?: string };
  /** Set when the user stops the run. */
  signal?: AbortSignal;
}

/** The chat a tool call belongs to. `resolve` maps it to the thread that owns the resource, when that differs. */
export function threadOf(cfg: ToolConfig | undefined, resolve: (threadId: string) => string = (id) => id): string {
  const id = cfg?.configurable?.thread_id;
  if (!id) {
    throw new Error('No thread for this call.');
  }

  return resolve(String(id));
}

/** The folder the chat works in, or an empty string when the call has none. */
export const workspaceOf = (cfg: ToolConfig | undefined): string => String(cfg?.configurable?.workspace ?? '');

/** A tool that fails returns the message to the model, which can then correct itself, instead of aborting the whole run. */
// A tool's arguments are checked by its zod schema, so each handler destructures them without restating the type.
export const safe =
  // oxlint-disable-next-line typescript/no-explicit-any -- the handlers destructure arguments their zod schema already checked; `unknown` would make every handler, here and outside this folder, restate its schema as a type
  <TArgs = any, TConfig extends ToolConfig = ToolConfig>(run: (args: TArgs, cfg: TConfig) => unknown) =>
    async (args: TArgs, cfg: TConfig): Promise<string> => {
      try {
        return String(await run(args, cfg));
      } catch (e) {
        return `Error: ${errorMessage(e)}`;
      }
    };

/** A refusal or failure from the file backend, put the way the file tools word it. */
export function filesFailure(error: unknown, shown: string, outside = `'${shown}' is outside the workspace.`): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/traversal|outside root/i.test(message)) {
    return `Error: ${outside}`;
  }

  if (/ENOENT|^File '.*' not found/.test(message)) {
    return `Error: No file at ${shown}.`;
  }

  return message.startsWith('Error') ? message : `Error: ${message}`;
}

/** Wire-safe envelope for a bridged tool result so `content_and_artifact` `[content, undefined]` tuples never put `undefined` in an array. */
export interface PackedToolResult {
  content: unknown;
  artifact?: unknown;
}

/** Packs a LangChain tool result into a plain object safe for `wire.ts` serialization. */
export function packToolResult(result: unknown, isContentAndArtifact: boolean): PackedToolResult {
  if (isContentAndArtifact && Array.isArray(result) && result.length === 2) {
    return result[1] === undefined ? { content: result[0] } : { content: result[0], artifact: result[1] };
  }

  return { content: result };
}

/** Unpacks a wire-safe `PackedToolResult` back to the shape LangChain expects (`[content, artifact]` or `content`). */
export function unpackToolResult(packed: PackedToolResult, isContentAndArtifact: boolean): unknown {
  return isContentAndArtifact ? [packed.content, packed.artifact] : packed.content;
}
