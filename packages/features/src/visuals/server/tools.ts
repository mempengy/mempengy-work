import { statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { tool } from 'langchain';
import { z } from 'zod';
import { foldersOf, inWorkspace, relativeTo, rootFor, threadOf, workspaceOf, type ToolConfig } from '@mempengy/feature-api/main';
import { errorMessage, sensitivePath } from '@mempengy/shared/feature-api/shared';
import { FRAME_HEIGHT, clampHeight, type Shown } from '@mempengy/shared/features/visuals/common/shown';
import type { ShownStore } from './store';

const IMAGES = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** A file of the chat's folders that may be copied out to be shown. */
function fileOf(cfg: ToolConfig, given: string): string {
  const { root, path } = rootFor(workspaceOf(cfg), foldersOf(cfg), given);
  if (!workspaceOf(cfg)) {
    throw new Error('This chat has no folder to read from.');
  }

  const abs = inWorkspace(root, path);
  if (sensitivePath(relativeTo(root, abs))) {
    throw new Error(`'${given}' may hold secrets, so it is not shown.`);
  }

  if (!statSync(abs, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`'${given}' is not a file.`);
  }

  return abs;
}

type Result = [string, { chatView: { feature: string; payload: string } } | undefined];

/** The reply the model reads, and beside it what the chat draws. */
const showing =
  <TArgs>(present: (args: TArgs, cfg: ToolConfig) => Shown | Promise<Shown>) =>
  async (args: TArgs, cfg: ToolConfig): Promise<Result> => {
    try {
      const show = await present(args, cfg);

      return [
        'Shown to the user. It is already on screen at this point in the chat: do not add a link, marker or [[...]] for it.',
        { chatView: { feature: 'visuals', payload: JSON.stringify(show) } }
      ];
    } catch (e) {
      return [`Error: ${errorMessage(e)}`, undefined];
    }
  };

/** Put a picture or a pre-built page in the chat reply. Neither reaches the network, so neither asks. */
export function showTools(store: ShownStore) {
  return [
    tool(
      showing(({ path, alt, caption }: { path: string; alt: string; caption?: string }, cfg) => {
        const abs = fileOf(cfg, path);
        if (!IMAGES.has(extname(abs).toLowerCase())) {
          throw new Error('Only png, jpg, gif, webp and svg pictures can be shown.');
        }

        if (statSync(abs).size > MAX_IMAGE_BYTES) {
          throw new Error('The picture is over 8 MB.');
        }

        const entry = basename(abs);

        return store.add(threadOf(cfg), { kind: 'image', title: alt, entry, ...(caption ? { caption } : {}) }, [[abs, entry]]);
      }),
      {
        name: 'show_image',
        responseFormat: 'content_and_artifact',
        description:
          'Show the user a picture file in the chat (png, jpg, gif, webp or svg), such as a plot or diagram you generated. It appears in the chat at the point of the call, with no link or [[...]] marker needed. You get no view of it.',
        schema: z.object({
          path: z.string().describe('The picture file, in the chat’s folders.'),
          alt: z.string().min(1).describe('A short description of what the picture shows.'),
          caption: z.string().optional().describe('Optional line under the picture.')
        })
      }
    ),
    tool(
      showing(({ title, path, files, height }: { title: string; path: string; files?: string[]; height?: number }, cfg) => {
        const page = fileOf(cfg, path);
        if (!['.html', '.htm'].includes(extname(page).toLowerCase())) {
          throw new Error('path must be an .html file.');
        }

        const root = dirname(page);
        const all = new Map<string, string>([[basename(page), page]]);
        for (const file of files ?? []) {
          const abs = fileOf(cfg, file);
          const name = relative(resolve(root), abs);
          if (!name || name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name)) {
            throw new Error(`'${file}' must be in the same folder as the page or below it.`);
          }

          all.set(name.split(sep).join('/'), abs);
        }

        return store.add(
          threadOf(cfg),
          { kind: 'page', title, entry: basename(page), ...(height ? { height: clampHeight(height) } : {}) },
          [...all].map(([name, abs]) => [abs, name])
        );
      }),
      {
        name: 'show_frame',
        responseFormat: 'content_and_artifact',
        description:
          'Show the user a pre-built HTML page live in the chat, in a sandboxed frame: an interactive viewer, plot or simulation. The frame has NO network access: no CDNs, no APIs, no remote images or fonts. Build the page first as files (bundle libraries into local scripts, save the data beside them), then pass the page and every file it loads; refer to them by relative URL. ES module scripts and fetch() of the listed files work. The frame appears in the chat at the point of the call, with no link or [[...]] marker needed. You get no view of the result.',
        schema: z.object({
          title: z.string().min(1).describe('Short title shown above the frame.'),
          path: z.string().describe('The .html file.'),
          files: z.array(z.string()).max(100).optional().describe('Every other file the page loads (scripts, styles, data), in the page’s folder or below it.'),
          height: z
            .number()
            .optional()
            .describe(`Frame height in px (${FRAME_HEIGHT.min} to ${FRAME_HEIGHT.max}). Leave out to fit the content; set it for a page that fills its frame.`)
        })
      }
    )
  ];
}
