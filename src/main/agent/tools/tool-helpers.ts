import { errorMessage } from '../../../shared/errors';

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
  <A = any, C extends ToolConfig = ToolConfig>(f: (a: A, cfg: C) => unknown) =>
  async (a: A, cfg: C): Promise<string> => {
    try {
      return String(await f(a, cfg));
    } catch (e) {
      return `Error: ${errorMessage(e)}`;
    }
  };
