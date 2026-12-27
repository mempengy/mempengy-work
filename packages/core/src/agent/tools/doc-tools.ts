import { tool } from 'langchain';
import { z } from 'zod';
import { posix } from 'node:path';
import { extractText, kindOf, MAX_FILE } from '../documents/documents';
import { filesFailure, safe, type ToolConfig } from './tool-helpers';
import { backendPathOf, filesScopeOf, rootFor } from '../roots';
import { filesFor, type Workspace } from '../../workspace';

const MAX_CHARS = 60_000;

/** The text of a document in the folder or an added one, read through the workspace. */
async function documentText(files: Workspace['files'], cfg: ToolConfig, path: string, offset: number | undefined): Promise<string> {
  const kind = kindOf(path);
  if (!kind) {
    throw new Error('Supported files: .pdf, .docx, .xlsx, .pptx. Use read_file for text files.');
  }

  const scope = filesScopeOf(cfg);
  const backendPath = backendPathOf(rootFor(scope.workspace, scope.folders, path), path);
  const backend = files(scope);
  // A file that is far too big is turned away before it is read; the listing is only for that, so it may fail without harm.
  const listing = await backend.ls(posix.dirname(backendPath));
  const entry = listing.files?.find((candidate) => candidate.path === backendPath);
  if ((entry?.size ?? 0) > MAX_FILE) {
    throw new Error('That file is larger than 30 MB.');
  }

  const [download] = await backend.downloadFiles([backendPath]);
  if (download?.error === 'invalid_path') {
    throw new Error(`'${path}' is outside the workspace.`);
  }

  if (!download?.content) {
    throw new Error(`No file at ${path}.`);
  }

  if (download.content.length > MAX_FILE) {
    throw new Error('That file is larger than 30 MB.');
  }

  const text = await extractText(Buffer.from(download.content), kind);
  const from = offset ?? 0;
  const more =
    text.length > from + MAX_CHARS
      ? `\n[Showing characters ${from}-${from + MAX_CHARS} of ${text.length}. Call again with offset ${from + MAX_CHARS} for more.]`
      : '';

  return text.slice(from, from + MAX_CHARS) + more;
}

/** Open PDF and Office files, inside the workspace. (Word, Excel and PowerPoint files are made as artifacts: see artifact_create and office-tools.) */
export function documentTools(files: Workspace['files'] = filesFor) {
  return [
    tool(
      safe(async ({ path, offset }: { path: string; offset?: number }, cfg) => {
        try {
          return await documentText(files, cfg, path, offset);
        } catch (error) {
          throw new Error(filesFailure(error, path).replace(/^Error: /, ''));
        }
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
