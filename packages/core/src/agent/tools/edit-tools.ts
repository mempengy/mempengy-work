import { ToolMessage, tool } from 'langchain';
import { z } from 'zod';
import { duplicateHint, notFoundHint } from './edit-hints';
import { assertWritable, backendPathOf, filesScopeOf, rootFor } from '../roots';
import { filesFor, type Workspace } from '../../workspace';
import { filesFailure, type ToolConfig } from './tool-helpers';

const EditSchema = z.object({
  old_string: z.string().describe('Exact text to replace, including whitespace. Must match once unless replace_all is true.'),
  new_string: z.string().describe('The replacement text. Must differ from old_string.'),
  replace_all: z.boolean().optional().describe('Replace every occurrence instead of requiring a single match (default false).')
});

export interface AppliedEdits {
  text: string;
  replaced: number;
}

/** Applies the edits in order to `text` in memory. Throws, naming the failing edit, and changes nothing outside the returned value. */
export function applyEdits(text: string, edits: z.infer<typeof EditSchema>[]): AppliedEdits {
  let out = text;
  let replaced = 0;
  edits.forEach((e, i) => {
    const editNumber = i + 1;
    if (!e.old_string) {
      throw new Error(`Edit ${editNumber}: old_string is empty.`);
    }

    if (e.old_string === e.new_string) {
      throw new Error(`Edit ${editNumber}: old_string and new_string are the same.`);
    }

    const count = out.split(e.old_string).length - 1;
    if (count === 0) {
      throw new Error(
        `Edit ${editNumber}: old_string was not found${i ? ' (earlier edits in this call may have changed it)' : ''}. Nothing was changed.${notFoundHint(out, e.old_string)}`
      );
    }

    if (count > 1 && !e.replace_all) {
      throw new Error(
        `Edit ${editNumber}: old_string appears ${count} times${duplicateHint(out, e.old_string)}. Add surrounding lines to make it unique, or set replace_all. Nothing was changed.`
      );
    }

    out = e.replace_all ? out.split(e.old_string).join(e.new_string) : out.replace(e.old_string, () => e.new_string);
    replaced += e.replace_all ? count : 1;
  });

  return { text: out, replaced };
}

/** Tools for changing code beyond the stock single-edit tool. The files are read and written through the workspace. */
export function editTools(files: Workspace['files'] = filesFor) {
  return [
    tool(
      async (input: { path: string; edits: z.infer<typeof EditSchema>[] }, cfg: ToolConfig): Promise<string | ToolMessage> => {
        const failure = (message: string): string | ToolMessage =>
          cfg?.toolCall?.id ? new ToolMessage({ content: message, tool_call_id: cfg.toolCall.id, name: 'multi_edit', status: 'error' }) : message;
        const workspace = cfg?.configurable?.workspace;
        if (!workspace) {
          return failure('Error: This chat has no working folder.');
        }

        try {
          const scope = filesScopeOf(cfg);
          const at = rootFor(workspace, scope.folders, input.path);
          assertWritable(cfg, at.added);
          const backend = files(scope);
          const path = backendPathOf(at, input.path);
          const stale = await backend.checkFresh(path);
          if (stale) {
            return failure(stale);
          }

          // Read without noting the file; the write checks again, in case the file changed in between.
          const current = await backend.readRaw(path);
          if (current.error || !current.data) {
            return failure(`Error: '${input.path}' is not a file.`);
          }

          if (typeof current.data.content !== 'string') {
            return failure(`Error: '${input.path}' is not a text file.`);
          }

          const { text, replaced } = applyEdits(current.data.content, input.edits);
          const written = await backend.write(path, text);
          if (written.error) {
            return failure(filesFailure(written.error, input.path));
          }

          return `Applied ${input.edits.length} edit${input.edits.length === 1 ? '' : 's'} to ${input.path} (${replaced} replacement${replaced === 1 ? '' : 's'}).`;
        } catch (e) {
          return failure(filesFailure(e, input.path));
        }
      },
      {
        name: 'multi_edit',
        description:
          'Make several exact-text edits to one existing file in a single step. The edits apply in order, each to the result of the one before. If any edit fails (text not found, or found more than once without replace_all), nothing is written. Prefer this to repeated edit_file calls on the same file. Read the file first; the call is refused if the file changed since you read it.',
        schema: z.object({
          path: z.string().describe('The file to edit, relative to the workspace (a leading / is fine).'),
          edits: z.array(EditSchema).min(1).max(50)
        })
      }
    )
  ];
}
