import { tool } from 'langchain';
import { z } from 'zod';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { errorMessage } from '../../../shared/errors';
import { extractText, kindOf, MAX_FILE, writeDocx, writeXlsx } from '../office/documents';
import { safe, workspaceOf as wsOf, type ToolConfig } from './tool-helpers';
import { assertWritable, foldersOf, rootFor } from '../roots';

const MAX_CHARS = 60_000;

/** A path the agent gave, made safe: inside the workspace after links are followed. */
export function inWorkspace(workspace: string, path: string): string {
  if (!workspace) {
    throw new Error('No folder is open.');
  }

  const root = realpathSync(workspace);
  const abs = resolve(root, isAbsolute(path) && !path.startsWith(root) ? `.${path}` : path);
  const rel = relative(root, abs);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('That path is outside the folder you are working in.');
  }

  // Follow links on the part that exists, so a link inside the folder cannot lead out of it.
  let probe = abs;
  while (!existsSync(probe) && probe !== root) {
    probe = dirname(probe);
  }

  const real = realpathSync(probe);
  const back = relative(root, real);
  if (back.startsWith('..') || isAbsolute(back)) {
    throw new Error('That path is outside the folder you are working in.');
  }

  return abs;
}

/** `inWorkspace` for a call: in the main folder or an added one. `write` refuses a folder the chat may only read. */
export function inFolders(cfg: Parameters<typeof wsOf>[0], path: string, write = false): string {
  const at = rootFor(wsOf(cfg), foldersOf(cfg), path);
  if (write) {
    assertWritable(cfg, at.added);
  }

  return inWorkspace(at.root, at.path);
}

/** Saves a file for a call. The reply says so to the model; the path beside it tells the window which file to open. */
const saving =
  <TArgs>(ext: string, make: (args: TArgs) => Promise<{ bytes: Uint8Array; note: string }>) =>
  async (args: TArgs & { path: string }, cfg: ToolConfig): Promise<[string, { files: string[] } | undefined]> => {
    try {
      const abs = inFolders(cfg, args.path.endsWith(ext) ? args.path : args.path + ext, true);
      const { bytes, note } = await make(args);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, bytes);
      const rel = relative(realpathSync(wsOf(cfg)), abs);

      return [`Wrote ${rel} ${note}.`, { files: [rel.startsWith('..') ? abs : rel] }];
    } catch (e) {
      return [`Error: ${errorMessage(e)}`, undefined];
    }
  };

/** Open PDF and Office files, and make Word and Excel files, inside the workspace. (PowerPoint decks are made as artifacts: see office-tools.) */
export function documentTools() {
  return [
    tool(
      safe(async ({ path, offset }: { path: string; offset?: number }, cfg) => {
        const abs = inFolders(cfg, path);
        const kind = kindOf(abs);
        if (!kind) {
          throw new Error('Supported files: .pdf, .docx, .xlsx, .pptx. Use read_file for text files.');
        }

        if (!existsSync(abs)) {
          throw new Error(`No file at ${path}.`);
        }

        if (statSync(abs).size > MAX_FILE) {
          throw new Error('That file is larger than 30 MB.');
        }

        const text = await extractText(readFileSync(abs), kind);
        const from = offset ?? 0;
        const more =
          text.length > from + MAX_CHARS
            ? `\n[Showing characters ${from}-${from + MAX_CHARS} of ${text.length}. Call again with offset ${from + MAX_CHARS} for more.]`
            : '';

        return text.slice(from, from + MAX_CHARS) + more;
      }),
      {
        name: 'read_document',
        description:
          'Read the text of a PDF, Word (.docx), Excel (.xlsx) or PowerPoint (.pptx) file in the workspace. Word headings come back as # lines and tables as rows; Excel comes back as tab-separated rows per sheet with formulas shown; slides are numbered with their notes; PDF pages are numbered. Pictures are not read. Long files continue with offset.',
        schema: z.object({ path: z.string().describe('Path of the file, relative to the workspace.'), offset: z.number().int().min(0).optional() })
      }
    ),
    tool(
      saving('.docx', async ({ markdown }: { markdown: string }) => ({ bytes: await writeDocx(markdown), note: `(${markdown.length} characters of content)` })),
      {
        name: 'write_docx',
        responseFormat: 'content_and_artifact',
        description:
          'Create a Word (.docx) file in the workspace from Markdown: headings (#), paragraphs, bullet and numbered lists, tables, **bold**, *italic* and `code`. Use it when the user wants a Word file to send or print; for reading and editing together, use an artifact. Replaces a file with the same name.',
        schema: z.object({ path: z.string().describe('Where to save it, relative to the workspace, like reports/summary.docx.'), markdown: z.string().min(1) })
      }
    ),
    tool(
      saving('.xlsx', async ({ sheets }: { sheets: { name: string; rows: (string | number | boolean | null)[][] }[] }) => ({
        bytes: await writeXlsx(sheets),
        note: `with ${sheets.length} sheet${sheets.length === 1 ? '' : 's'}`
      })),
      {
        name: 'write_xlsx',
        responseFormat: 'content_and_artifact',
        description:
          'Create an Excel (.xlsx) file in the workspace. Each sheet is a list of rows; the first row is the bold header. Numbers stay numbers. A text cell that starts with = is a formula, like "=SUM(B2:B9)". Replaces a file with the same name.',
        schema: z.object({
          path: z.string().describe('Where to save it, relative to the workspace.'),
          sheets: z
            .array(z.object({ name: z.string(), rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))) }))
            .min(1)
            .max(20)
        })
      }
    )
  ];
}
