import { tool } from 'langchain';
import { z } from 'zod';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { extractText, kindOf, MAX_FILE } from '../documents/documents';
import { safe, workspaceOf as wsOf } from './tool-helpers';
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

/** Open PDF and Office files, inside the workspace. (Word, Excel and PowerPoint files are made as artifacts: see artifact_create and office-tools.) */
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
    )
  ];
}
