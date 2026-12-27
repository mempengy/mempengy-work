import { tool } from 'langchain';
import { z } from 'zod';
import { type ArtifactStore, refuseAmbiguous, authorArg, titleArg, inFolders, safe, type ToolConfig } from '@mempengy/feature-api/main';
import type { OfficeFormat } from '@mempengy/shared/features/office/common/format';
import { officeLinkMarker } from '@mempengy/shared/features/office/common/live';
import type { OfficeLive } from './live';
import type { SlidePin } from '@mempengy/shared/features/office/common/slide-pin';
import { THEMES } from '@mempengy/shared/features/office/common/engine/pptx';
import {
  compact,
  createOffice,
  editDeck,
  explain,
  findIn,
  outlineOf,
  brandSchema,
  contactSheet,
  previewOf,
  type Preview,
  readPart,
  replaceText,
  themeOfDeck,
  sheetSchema,
  slideSchema,
  textOf,
  withPuck,
  writeCells
} from '@mempengy/shared/features/office/common/engine/office';
import { OfficeFiles, type Callers } from './files';
import { seesImages } from '@mempengy/shared/feature-api/shared';

const idArg = z.number().optional().describe('Artifact id from artifact_list. Needed when the chat has more than one artifact.');

/** Whether the chat's model can be shown pictures. APIs that refuse them in tool results are handled by the ToolImages middleware. */
const canSeeImages = (configurable: { model?: string; vision?: boolean } | undefined): boolean => configurable?.vision ?? seesImages(configurable?.model);

const createSchema = z.object({
  format: z.enum(['xlsx', 'pptx']),
  title: titleArg('The name shown on the tab, and the document title').min(1),
  theme: z
    .enum(Object.keys(THEMES) as [string, ...string[]])
    .optional()
    .describe('pptx only.'),
  brand: brandSchema.optional().describe('pptx only.'),
  template: z.string().optional().describe('pptx only: workspace path of a .pptx or .potx to build on.'),
  slides: z.array(slideSchema).min(1).max(60).optional().describe('pptx only.'),
  sheets: z.array(sheetSchema).min(1).max(20).optional().describe('xlsx only.'),
  replace: z.boolean().optional().describe('Only when the user asked to start over: replace the file that already has this title.'),
  author: authorArg
});

const createDescription =
  `Create an Excel (xlsx) or PowerPoint (pptx) file as an artifact: the user sees it beside the chat, edits it, and downloads it. Use this whenever the user wants a real Office file, including slide decks: it needs no shell, npm install, network or folders outside the workspace, so do not build the file with a script (pptxgenjs, python-docx and the like) and do not use unsandboxed commands for it. Use artifact_create for a written deliverable that is just text. A title that already exists for the same format is refused: change that file with office_xlsx_write, office_replace, office_pptx_edit or office_pptx_replace_slide. ` +
  `To fill a blank file the user started, call this with its exact title. Pass replace: true only when the user asked you to start an existing file over; the old version stays in its history. ` +
  `xlsx: pass sheets; each is a list of rows, the first row is the bold header, numbers stay numbers, and a text cell that starts with = is a formula like "=SUM(B2:B9)". ` +
  `pptx: pass slides, each with a layout and its content; the theme does the design. Layouts: title, section, statement (title = one big sentence, subtitle), closing (title, subtitle); agenda, cards, process, timeline, funnel, matrix (title, items[{title, text, icon}]; matrix also xAxis, yAxis); bullets (title, bullets); two_column (title, leftTitle, left, rightTitle, right); table (title, rows with a header first); chart (title, chart {type bar|column|line|pie|doughnut, labels, series[{name, values}], highlight, sort, prefix, suffix}, callout, bullets = up to 4 takeaways); kpi (title, stats[{value, label, delta, icon}]); diagram (title, nodes[{id, label}], edges[{from, to, label}]); image, image_text, image_full (image = path of a png/jpg in the workspace); quote (quote, attribution). ` +
  `Themes: ${Object.keys(THEMES).join(
    ', '
  )} (default first); brand overrides its accent colors and font. template = path of the user's own .pptx/.potx in the workspace (16:9) to use its masters, colors and fonts instead. The result lists layout problems to fix.`;

const titleTaken = (same: { id: number; title: string }, format: OfficeFormat) =>
  `#${same.id} "${same.title}" already exists, so nothing was changed. Change it with ${format === 'xlsx' ? 'office_xlsx_write' : 'office_replace, office_pptx_edit or office_pptx_replace_slide'}. Pass replace: true only if the user asked you to start it over, or use another title for a separate file.`;

/** What the model is told about a new file, with every slide as a picture when it can see them. */
async function withThumbnails(summary: string, bytes: Uint8Array) {
  const sheet = await contactSheet(bytes);
  const head = `${summary}\nAll ${sheet.shown === sheet.count ? '' : `first ${sheet.shown} of ${sheet.count} `}slides are below. Look them over as a critic would and fix what is weak with office_pptx_replace_slide.`;

  return [
    { type: 'text', text: head },
    { type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from(sheet.png).toString('base64')}` } }
  ];
}

async function createFile(files: OfficeFiles, args: z.infer<typeof createSchema>, cfg: ToolConfig) {
  const { store } = files;
  const { format, title, theme, brand, template, slides, sheets, replace, author } = args;
  try {
    const taskId = files.taskOf(cfg);
    // A title in use would swap out what the user may be editing. A file still blank (one the user just started) can be filled.
    const named = (await store.list(taskId)).filter(
      (doc) => doc.kind === 'file' && doc.format === format && doc.title.toLowerCase() === title.trim().toLowerCase()
    );
    refuseAmbiguous(named, format === 'xlsx' ? 'office_xlsx_write' : 'office_replace, office_pptx_edit or office_pptx_replace_slide');
    const same = named[0];
    const blank = !!same && (await files.isBlankFile(taskId, same.id, format));
    if (same && !replace && !blank) {
      throw new Error(titleTaken(same, format));
    }

    const before = (await store.list(taskId)).length;
    const { bytes, warnings } = await createOffice({ format, title, theme, brand, template, slides, sheets }, (path) => inFolders(cfg, path));
    const markdown = await textOf(bytes, format);
    // Creating over a file replaces all of it.
    if (same) {
      await files.guard.assertFree(cfg, same.id, () => true);
    }

    const artifact = await store.createFile(taskId, title, {
      format,
      bytes,
      markdown,
      actor: files.actorFor(cfg),
      author: store.authorNamed(taskId, author),
      reauthor: blank
    });
    const made = (await store.list(taskId)).length > before;
    const lint = warnings.length
      ? `\nLayout problems to fix (use office_pptx_replace_slide or office_pptx_edit):\n- ${warnings.slice(0, 16).join('\n- ')}`
      : '';
    const summary = `${made ? 'Created' : 'Replaced'} ${format.toUpperCase()} file #${artifact.id} "${artifact.title}" (version ${artifact.version}). The user sees and edits it in the pane. Change it with office_replace, office_pptx_replace_slide, office_pptx_edit or office_xlsx_write; read it with office_outline. Link it in chat with ${officeLinkMarker(artifact.id, artifact.title)} on its own line.${lint}`;
    if (format !== 'pptx' || !canSeeImages(cfg?.configurable)) {
      return summary;
    }

    return await withThumbnails(summary, bytes);
  } catch (e) {
    return `Error: ${e instanceof Error ? e.message : String(e)}`;
  }
}

function createTool(files: OfficeFiles) {
  return tool((args, cfg: ToolConfig) => createFile(files, args, cfg), {
    name: 'office_create',
    description: createDescription,
    schema: createSchema
  });
}

function outlineTool(files: OfficeFiles) {
  const { read } = files;

  return tool(
    safe(async ({ artifact_id, offset, limit, sheet }, cfg) => compact(await read(cfg, artifact_id, (doc) => outlineOf(doc, { offset, limit, sheet })))),
    {
      name: 'office_outline',
      description:
        "The structure of an Excel or PowerPoint artifact (stored in the app's artifact store, not as a file in the workspace), including what the user changed in it. pptx: slides with titles and shapes. xlsx: sheets with their used ranges. Start here before editing; page through large files with offset and limit.",
      schema: z.object({
        artifact_id: idArg,
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        sheet: z.string().optional().describe('xlsx only: one sheet.')
      })
    }
  );
}

function readPartTool(files: OfficeFiles) {
  const { read } = files;

  return tool(
    safe(async ({ artifact_id, ...args }, cfg) => compact(await read(cfg, artifact_id, (doc) => readPart(doc, args)))),
    {
      name: 'office_read',
      description:
        'Read one part of an Office artifact in detail (stored in the app\'s artifact store, not on disk in the workspace). pptx: pass slide (1-based) for its shapes, text runs and formatting. xlsx: pass range like "A1:D20" (and sheet) for values and formulas. For the whole file as text, use artifact_read.',
      schema: z.object({
        artifact_id: idArg,
        slide: z.number().int().min(1).optional(),
        ref: z.string().optional(),
        sheet: z.string().optional(),
        range: z.string().optional(),
        start: z.number().int().min(0).optional(),
        length: z.number().int().min(1).optional()
      })
    }
  );
}

/** The slide to show and what to draw on it: the page asked for, or a pinned comment's slide with its puck. A string says why not. */
async function pinnedView(files: OfficeFiles, threadId: string, artifactId: number, { page, comment }: { page?: number; comment?: number }) {
  if (!comment) {
    return { page, draw: async (preview: Preview) => preview.png };
  }

  const found = await files.store.anchors?.anchorOf(threadId, artifactId, comment);
  const pin = found?.anchor as SlidePin | undefined;
  const slide = Number(/^Slide (\d+)$/.exec(found?.quote ?? '')?.[1]);
  const at = pin?.lost === 'slide' ? undefined : pin?.at;
  const spot = slide && at ? { slide, at } : null;

  return spot
    ? { page: spot.slide, draw: (preview: Preview) => withPuck(preview, spot.at, String(comment)) }
    : `Error: comment #${comment} is not pinned to a spot on a slide of #${artifactId}.`;
}

function previewTool(files: OfficeFiles) {
  const { taskOf, target, guard } = files;

  return tool(
    async ({ artifact_id, page: asked, comment }, cfg) => {
      try {
        const { artifact, bytes } = await target(taskOf(cfg), artifact_id);
        await guard.renew(cfg, artifact.id);
        const view = await pinnedView(files, taskOf(cfg), artifact.id, { page: asked, comment });
        if (typeof view === 'string') {
          return view;
        }

        const { page } = view;
        if (artifact.format === 'pptx' && !page && canSeeImages(cfg?.configurable)) {
          const sheetImage = await contactSheet(bytes);
          const head = `${sheetImage.shown} of ${sheetImage.count} slides of #${artifact.id} "${artifact.title}" (version ${artifact.version}). Pass page for one slide at full size.`;

          return [
            { type: 'text', text: head },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from(sheetImage.png).toString('base64')}` } }
          ];
        }

        const preview = await previewOf(bytes, artifact.format, page ?? 1).catch((e) => Promise.reject(explain(e)));
        const what = artifact.format === 'pptx' ? 'Slide' : 'Page';
        const head = `${what} ${preview.page} of ${preview.pageCount} of #${artifact.id} "${artifact.title}" (version ${artifact.version}), ${preview.width}x${preview.height}.${preview.warnings.length ? ` ${preview.warnings.join(' ')}` : ''}`;
        if (!canSeeImages(cfg?.configurable)) {
          return `${head}\nThis model cannot be shown pictures from tools, so there is no image. Check the layout from the text: office_read slide ${preview.page} for shapes and positions.`;
        }

        const url = `data:image/png;base64,${Buffer.from(await view.draw(preview)).toString('base64')}`;

        return [
          { type: 'text', text: head },
          { type: 'image_url', image_url: { url } }
        ];
      } catch (e) {
        return `Error: ${e instanceof Error ? e.message : String(e)}`;
      }
    },
    {
      name: 'office_preview',
      description:
        'Look at a PowerPoint artifact as a picture, the way the user sees it: all slides as thumbnails, or one slide with page. Use it after creating or editing a deck or document to check the layout: text that overflows or is cut off, crowded or empty slides, overlapping shapes, a chart that is hard to read. Fix what you see with office_pptx_replace_slide, office_pptx_edit or office_replace. Pages and slides are 1-based. Start with the thumbnails, then open a slide that looks wrong. Pass comment to see where a pinned comment points. Excel has no page view.',
      schema: z.object({
        artifact_id: idArg,
        page: z.number().int().min(1).max(500).optional().describe('One slide, from 1. Leave out for all slides at once.'),
        comment: z.number().int().optional().describe('A comment id: shows its slide with a puck numbered by that id where it points.')
      })
    }
  );
}

function findTool(files: OfficeFiles) {
  const { read } = files;

  return tool(
    safe(async ({ artifact_id, query, limit }, cfg) => compact(await read(cfg, artifact_id, (doc) => findIn(doc, query, limit)))),
    {
      name: 'office_find',
      description:
        'Find exact text (case-sensitive, literal) in an Office artifact. Returns where it is (slide, paragraph ref or cell) with the surrounding text. Use it to copy the exact wording before office_replace.',
      schema: z.object({ artifact_id: idArg, query: z.string().min(1), limit: z.number().int().min(1).max(100).optional() })
    }
  );
}

function replaceTool(files: OfficeFiles) {
  const { taskOf, change } = files;

  return tool(
    safe(async ({ artifact_id, edits }, cfg) =>
      change(
        taskOf(cfg),
        artifact_id,
        async (doc) => {
          const { replaced, report } = await replaceText(doc, edits);

          return [`${replaced} replacement${replaced === 1 ? '' : 's'}:`, ...report];
        },
        { cfg }
      )
    ),
    {
      name: 'office_replace',
      description:
        'Replace exact text in a PowerPoint artifact and keep its formatting. Each find must be the exact wording (check with office_find) and must occur once, unless you set all: true or, for pptx, name the slide. All edits apply together or not at all. For Excel use office_xlsx_write; for slides, shapes, notes or tables use office_pptx_edit, and to redo a whole slide use office_pptx_replace_slide.',
      schema: z.object({
        artifact_id: idArg,
        edits: z
          .array(
            z.object({
              find: z.string().min(1),
              replace: z.string(),
              slide: z.number().int().min(1).optional().describe('pptx: only this slide (1-based).'),
              all: z.boolean().optional()
            })
          )
          .min(1)
          .max(32)
      })
    }
  );
}

function editTool(files: OfficeFiles) {
  const { taskOf, target, change } = files;

  return tool(
    safe(async ({ artifact_id, edits }, cfg) => {
      const theme = await themeOfDeck((await target(taskOf(cfg), artifact_id)).bytes);

      return change(taskOf(cfg), artifact_id, (doc) => [compact(editDeck(doc, edits, (path) => inFolders(cfg, path), theme))], {
        cfg
      });
    }),
    {
      name: 'office_pptx_edit',
      description:
        "Change a PowerPoint artifact with 1-32 structured edits, applied together or not at all. The deck lives in the app's artifact store, not as a file on disk in the workspace, so never use shell commands or unsandboxed access to find or edit it. Slides are numbered from 1, as the user sees them, and a number after a delete or insert shifts. Ops: " +
        'replace_text {shape, text} (whole shape; \\n starts a paragraph); set_paragraphs {shape, paragraphs:[{runs:[{text}], bullet?}]}; find_replace {query, replacement, shape?, slide?, caseSensitive?}; ' +
        'add_slide {index?, layout?}; duplicate_slide {slide, after?}; delete_slide {slide}; move_slide {slide, index or after or before}; ' +
        'add_text_box {slide, name, rect, text, style?}; add_shape {slide, name, rect, geometry, fill?}; add_image_file {slide, name, rect, path} (a png/jpg/gif in the workspace); set_notes {slide, text}; ' +
        'add_comment {slide, author, text}; reply_comment {comment, author, text}; resolve_comment {comment, resolved?}; insert_table_row / delete_table_row / insert_table_column / delete_table_column {shape + row or column index, position, cells?}. ' +
        "To stay on the deck's theme, write colors as bg, panel, text, muted, accent or accent2 (fill, or style.color) and give style.role heading, body or muted instead of a font. " +
        'Shape ids come from office_outline or office_read. Rectangles are in points (decks made by office_create are 960 x 540; office_outline gives the size). Put a bullet list in one shape with set_paragraphs and bullet: true. add_slide makes an empty slide: add text boxes to it. For wording changes prefer office_replace.',
      schema: z.object({ artifact_id: idArg, edits: z.array(z.record(z.string(), z.unknown())).min(1).max(32) })
    }
  );
}

function replaceSlideTool(files: OfficeFiles) {
  const { taskOf, replaceOne } = files;

  return tool(
    safe(async ({ artifact_id, slide, spec, theme, brand, insert }, cfg) =>
      replaceOne({ taskId: taskOf(cfg), id: artifact_id, slide, spec, cfg, redo: { theme, brand, insert } })
    ),
    {
      name: 'office_pptx_replace_slide',
      description:
        "Redo one slide of a PowerPoint artifact, or insert a new one (insert: true puts it before that number; one past the end appends), from a slide spec, the same fields as a slide in office_create, designed by the deck's theme. Use it to fix or redesign a slide (a crowded layout, bullets that should be a chart, table or big numbers). For a composition that no layout offers, place shapes with office_pptx_edit. " +
        'Everything on the old slide is replaced, including shapes the user added, so read it first with office_read and carry over what should stay. Speaker notes are kept unless the spec has notes. Other slides are not touched. ' +
        'The theme is picked up from the deck; pass theme only when it was not made by office_create or you want a different look for this slide.',
      schema: z.object({
        artifact_id: idArg,
        slide: z.number().int().min(1).describe('Which slide, from 1.'),
        spec: slideSchema,
        insert: z.boolean().optional(),
        theme: z.enum(Object.keys(THEMES) as [string, ...string[]]).optional(),
        brand: brandSchema.optional().describe('Only with theme.')
      })
    }
  );
}

function writeTool(files: OfficeFiles) {
  const { taskOf, change } = files;

  return tool(
    safe(async ({ artifact_id, sheet, cells }, cfg) =>
      change(taskOf(cfg), artifact_id, (doc) => [compact(writeCells(doc, sheet, cells))], { writes: { sheet, cells }, cfg })
    ),
    {
      name: 'office_xlsx_write',
      description:
        'Write cells in an Excel artifact (stored in the app\'s artifact store, not as a file on disk in the workspace). Each cell is an A1 address with a value (text, number, boolean, null to clear) or a formula (like "=SUM(B2:B9)"). Formulas recalculate. Name the sheet when the workbook has several. Read cells first with office_read.',
      schema: z.object({
        artifact_id: idArg,
        sheet: z.string().optional(),
        cells: z
          .array(
            z.object({
              cell: z.string().describe('A1 address, like "B3".'),
              value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
              formula: z.string().optional()
            })
          )
          .min(1)
          .max(200)
      })
    }
  );
}

/**
 * Tools for Excel and PowerPoint artifacts. The file lives in the chat's artifacts, the user edits it in the pane, and these
 * tools read and change the same file. Each change is one new version, so the user can undo it from the history.
 */
export function officeTools(store: ArtifactStore, resourceThreadId: (threadId: string) => string = (id) => id, live?: OfficeLive, callers?: Callers) {
  const files = new OfficeFiles(store, resourceThreadId, live, callers);

  return [
    createTool(files),
    outlineTool(files),
    readPartTool(files),
    previewTool(files),
    findTool(files),
    replaceTool(files),
    editTool(files),
    replaceSlideTool(files),
    writeTool(files)
  ];
}
