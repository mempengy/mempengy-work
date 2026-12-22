import { tool } from 'langchain';
import { z } from 'zod';
import type { ArtifactStore, WriteOpts } from '../../artifacts';
import type { Artifact, OfficeFormat } from '../../../shared/ipc';
import { authorArg } from './artifact-tools';
import type { Actor } from '../../../shared/actor';
import { officeLinkMarker, type CellWrite, type SlideSpot } from '../../../shared/office';
import type { OfficeLive } from '../../office-live';
import { THEMES } from '../office/pptx';
import type { Redo } from '../office/pptx-replace';
import {
  blankOffice,
  compact,
  createOffice,
  editDeck,
  explain,
  findIn,
  outlineOf,
  brandSchema,
  contactSheet,
  previewOf,
  readPart,
  redoSlide,
  replaceText,
  themeOfDeck,
  sheetSchema,
  slideSchema,
  textOf,
  type DeckSlide,
  firstSheet,
  withDocument,
  withReplica,
  writeCells,
  type Doc
} from '../office/office';
import { inFolders } from './doc-tools';
import { seesImages } from '../../../shared/vision';
import { safe, threadOf, type ToolConfig } from './tool-helpers';

const idArg = z.number().optional().describe('Artifact id from artifact_list. Needed when the chat has more than one artifact.');

/**
 * Tools for Excel and PowerPoint artifacts. The file lives in the chat's artifacts, the user edits it in the pane, and these
 * tools read and change the same file. Each change is one new version, so the user can undo it from the history.
 */
/** Whether the chat's model can be shown pictures. APIs that refuse them in tool results are handled by the ToolImages middleware. */
const canSeeImages = (configurable: { model?: string; vision?: boolean } | undefined): boolean => configurable?.vision ?? seesImages(configurable?.model);

export function officeTools(
  store: ArtifactStore,
  resourceThreadId: (threadId: string) => string = (id) => id,
  live?: OfficeLive,
  actorOf: (threadId: string) => Actor = () => 'persona'
) {
  const taskOf = (cfg: Parameters<typeof threadOf>[0]) => threadOf(cfg, resourceThreadId);
  /** The actor of a call: the chat that is working, as in artifactTools. */
  const actorFor = (cfg: ToolConfig) => actorOf(threadOf(cfg));

  /**
   * Writes to one file run one after another, so two edits started together both land: each reads the file as the last one left it.
   * A failed write does not hold up the next one.
   */
  const queues = new Map<number, Promise<unknown>>();
  const serial = <T>(fileId: number, fn: () => Promise<T>): Promise<T> => {
    const next = (queues.get(fileId) ?? Promise.resolve()).catch(() => undefined).then(fn);
    queues.set(fileId, next);
    const done = () => {
      if (queues.get(fileId) === next) {
        queues.delete(fileId);
      }
    };

    next.then(done, done);

    return next;
  };

  /** The Office artifact a call refers to, and its file. */
  const target = (t: string, id: number | undefined): { a: Artifact & { format: OfficeFormat }; bytes: Uint8Array } => {
    const all = store.list(t).filter((d) => d.kind === 'office');
    const a = id ? store.get(t, id) : all.length === 1 ? store.get(t, all[0].id) : null;
    if (!a || a.kind !== 'office' || !a.format) {
      if (id) {
        throw new Error(`#${id} is not an Excel or PowerPoint file in this chat. Use artifact_list.`);
      }

      if (!all.length) {
        throw new Error('There is no Office file in this chat yet. Create one with office_create.');
      }

      throw new Error(`This chat has several Office files, so pass artifact_id: ${all.map((d) => `#${d.id} "${d.title}" (${d.format})`).join(', ')}.`);
    }

    const bytes = store.getBytes(t, a.id);
    if (!bytes) {
      throw new Error(`#${a.id} has no file stored.`);
    }

    return { a: a as Artifact & { format: OfficeFormat }, bytes };
  };

  /**
   * Opens the file, lets `fn` change it, and stores the result as a new version. Nothing is stored if `fn` throws.
   * A file the user has open also gets the change merged into its editor. For Excel that takes `writes`, the cells written.
   */
  const change = async (
    t: string,
    id: number | undefined,
    fn: (doc: Doc, a: Artifact) => Promise<string[]> | string[],
    writes: { sheet?: string; cells: CellWrite[] } | undefined,
    opts: WriteOpts
  ) =>
    serial(target(t, id).a.id, async () => {
      // Saves what the user typed before the file is read.
      const open = await live?.begin(target(t, id).a.id);
      const { a, bytes } = target(t, id);
      try {
        let sheet = writes?.sheet;
        let update: Uint8Array | undefined;
        let at: SlideSpot | undefined;
        let out: Uint8Array;
        let notes: string[];
        if (a.format === 'pptx' && open?.seed && open.state) {
          const r = await withReplica(open.seed, open.state, (doc) => fn(doc, a));
          ({ out, update, at, result: notes } = r);
        } else {
          ({ out, notes } = await withDocument(bytes, a.format, async (doc) => {
            if (writes) {
              sheet ??= firstSheet(doc);
            }

            const notes = await fn(doc, a);

            return { out: await doc.export(), notes };
          }));
        }

        const text = await textOf(out, a.format);
        // Nothing waits between this read and the write, so the file's version cannot change in between.
        const now = store.get(t, a.id);
        if (!now || now.version !== a.version) {
          throw new Error('The file changed while this edit was prepared. Read it again with office_outline and retry.');
        }

        const next = store.writeOffice(t, a.id, out, text, undefined, opts);
        // If the editor cannot take the change, its pane reopens the stored file instead.
        if (open && update) {
          await live!.apply(a.id, next.version, { format: 'pptx', update, at });
        } else if (open && writes && sheet) {
          await live!.apply(a.id, next.version, { format: 'xlsx', sheet, cells: writes.cells });
        }

        return [
          `Updated #${next.id} "${next.title}" to version ${next.version}.`,
          ...notes,
          `Link it in chat with ${officeLinkMarker(next.id, next.title)} on its own line.`
        ].join('\n');
      } catch (e) {
        throw explain(e);
      }
    });

  /**
   * Renders one slide again. An open editor cannot merge a rebuilt slide, so the file is stored and the pane reopens it.
   */
  const replaceOne = async (t: string, id: number | undefined, slide: number, spec: DeckSlide, cfg: ToolConfig, redo: Redo) =>
    serial(target(t, id).a.id, async () => {
      // Saves what the user typed before the file is read.
      const open = await live?.begin(target(t, id).a.id);
      const { a, bytes } = target(t, id);
      if (a.format !== 'pptx') {
        throw new Error('pptx_replace_slide works on PowerPoint files only.');
      }

      try {
        const current = open?.seed && open.state ? (await withReplica(open.seed, open.state, () => null)).out : bytes;
        const r = await redoSlide(current, slide, spec, (p) => inFolders(cfg, p), redo);
        const text = await textOf(r.bytes, 'pptx');
        const now = store.get(t, a.id);
        if (!now || now.version !== a.version) {
          throw new Error('The file changed while this edit was prepared. Read it again with office_outline and retry.');
        }

        const next = store.writeOffice(t, a.id, r.bytes, text, undefined, { actor: actorFor(cfg) });
        const lint = r.warnings.length ? [`Layout problems to fix:\n- ${r.warnings.join('\n- ')}`] : [];

        return [
          `${redo.insert ? 'Inserted' : 'Replaced'} slide ${slide} of #${next.id} "${next.title}" (theme ${r.theme}), now version ${next.version}.`,
          ...lint,
          `Link it in chat with ${officeLinkMarker(next.id, next.title)} on its own line.`
        ].join('\n');
      } catch (e) {
        throw explain(e);
      }
    });

  /** Reads from the file without changing it. */
  const read = async <T>(t: string, id: number | undefined, fn: (doc: Doc, a: Artifact) => T | Promise<T>) => {
    const { a, bytes } = target(t, id);
    try {
      return await withDocument(bytes, a.format, (doc) => fn(doc, a));
    } catch (e) {
      throw explain(e);
    }
  };

  return [
    tool(
      async ({ format, title, theme, brand, template, slides, sheets, replace, author }, cfg) => {
        try {
          const t = taskOf(cfg);
          // A title in use would swap out what the user may be editing. A file still blank (one the user just started) can be filled.
          const same = store.list(t).find((d) => d.kind === 'office' && d.format === format && d.title.toLowerCase() === title.trim().toLowerCase());
          const blank = !!same && store.get(t, same.id)?.markdown.trim() === (await textOf(await blankOffice(format), format)).trim();
          if (same && !replace && !blank) {
            throw new Error(
              `#${same.id} "${same.title}" already exists, so nothing was changed. Change it with ${format === 'xlsx' ? 'xlsx_write' : 'office_replace, pptx_edit or pptx_replace_slide'}. Pass replace: true only if the user asked you to start it over, or use another title for a separate file.`
            );
          }

          const before = store.list(t).length;
          const { bytes, warnings } = await createOffice({ format, title, theme, brand, template, slides, sheets }, (p) => inFolders(cfg, p));
          const a = store.createOffice(t, title, format, bytes, await textOf(bytes, format), {
            actor: actorFor(cfg),
            author: store.authorNamed(t, author),
            reauthor: blank
          });
          const made = store.list(t).length > before;
          const lint = warnings.length ? `\nLayout problems to fix (use pptx_replace_slide or pptx_edit):\n- ${warnings.slice(0, 16).join('\n- ')}` : '';
          const made_ = `${made ? 'Created' : 'Replaced'} ${format.toUpperCase()} file #${a.id} "${a.title}" (version ${a.version}). The user sees and edits it in the pane. Change it with office_replace, pptx_replace_slide, pptx_edit or xlsx_write; read it with office_outline. Link it in chat with ${officeLinkMarker(a.id, a.title)} on its own line.${lint}`;
          if (format !== 'pptx' || !canSeeImages(cfg?.configurable)) {
            return made_;
          }

          const sheet = await contactSheet(bytes);
          const head = `${made_}\nAll ${sheet.shown === sheet.count ? '' : `first ${sheet.shown} of ${sheet.count} `}slides are below. Look them over as a critic would and fix what is weak with pptx_replace_slide.`;

          return [
            { type: 'text', text: head },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from(sheet.png).toString('base64')}` } }
          ];
        } catch (e) {
          return `Error: ${e instanceof Error ? e.message : String(e)}`;
        }
      },
      {
        name: 'office_create',
        description:
          'Create an Excel (xlsx) or PowerPoint (pptx) file as an artifact: the user sees it beside the chat, edits it, and downloads it. Use this whenever the user wants a real Office file, including slide decks: it needs no shell, npm install, network or folders outside the workspace, so do not build the file with a script (pptxgenjs, python-docx and the like) and do not use unsandboxed commands for it. Use artifact_create for a written deliverable that is just text. A title that already exists for the same format is refused: change that file with xlsx_write, office_replace, pptx_edit or pptx_replace_slide. ' +
          'To fill a blank file the user started, call this with its exact title. Pass replace: true only when the user asked you to start an existing file over; the old version stays in its history. ' +
          'xlsx: pass sheets; each is a list of rows, the first row is the bold header, numbers stay numbers, and a text cell that starts with = is a formula like "=SUM(B2:B9)". ' +
          'pptx: pass slides, each with a layout and its content; the theme does the design. Layouts: title, section, statement (title = one big sentence, subtitle), closing (title, subtitle); agenda, cards, process, timeline, funnel, matrix (title, items[{title, text, icon}]; matrix also xAxis, yAxis); bullets (title, bullets); two_column (title, leftTitle, left, rightTitle, right); table (title, rows with a header first); chart (title, chart {type bar|column|line|pie|doughnut, labels, series[{name, values}], highlight, sort, prefix, suffix}, callout, bullets = up to 4 takeaways); kpi (title, stats[{value, label, delta, icon}]); diagram (title, nodes[{id, label}], edges[{from, to, label}]); image, image_text, image_full (image = path of a png/jpg in the workspace); quote (quote, attribution). ' +
          'Themes: ' +
          Object.keys(THEMES).join(', ') +
          " (default first); brand overrides its accent colors and font. template = path of the user's own .pptx/.potx in the workspace (16:9) to use its masters, colors and fonts instead. The result lists layout problems to fix.",
        schema: z.object({
          format: z.enum(['xlsx', 'pptx']),
          title: z.string().min(1).describe('The name shown on the tab, and the document title.'),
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
        })
      }
    ),
    tool(
      safe(async ({ artifact_id, offset, limit, sheet }, cfg) =>
        compact(await read(taskOf(cfg), artifact_id, (doc) => outlineOf(doc, { offset, limit, sheet })))
      ),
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
    ),
    tool(
      safe(async ({ artifact_id, ...a }, cfg) => compact(await read(taskOf(cfg), artifact_id, (doc) => readPart(doc, a)))),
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
    ),
    tool(
      async ({ artifact_id, page }, cfg) => {
        try {
          const { a, bytes } = target(taskOf(cfg), artifact_id);
          if (a.format === 'pptx' && !page && canSeeImages(cfg?.configurable)) {
            const s = await contactSheet(bytes);
            const head = `${s.shown} of ${s.count} slides of #${a.id} "${a.title}" (version ${a.version}). Pass page for one slide at full size.`;

            return [
              { type: 'text', text: head },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from(s.png).toString('base64')}` } }
            ];
          }

          const p = await previewOf(bytes, a.format, page ?? 1).catch((e) => Promise.reject(explain(e)));
          const what = a.format === 'pptx' ? 'Slide' : 'Page';
          const head = `${what} ${p.page} of ${p.pageCount} of #${a.id} "${a.title}" (version ${a.version}), ${p.width}x${p.height}.${p.warnings.length ? ' ' + p.warnings.join(' ') : ''}`;
          if (!canSeeImages(cfg?.configurable)) {
            return `${head}\nThis model cannot be shown pictures from tools, so there is no image. Check the layout from the text: office_read slide ${p.page} for shapes and positions.`;
          }

          const url = `data:image/png;base64,${Buffer.from(p.png).toString('base64')}`;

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
          'Look at a PowerPoint artifact as a picture, the way the user sees it: all slides as thumbnails, or one slide with page. Use it after creating or editing a deck or document to check the layout: text that overflows or is cut off, crowded or empty slides, overlapping shapes, a chart that is hard to read. Fix what you see with pptx_replace_slide, pptx_edit or office_replace. Pages and slides are 1-based. Start with the thumbnails, then open a slide that looks wrong. Excel has no page view.',
        schema: z.object({
          artifact_id: idArg,
          page: z.number().int().min(1).max(500).optional().describe('One slide, from 1. Leave out for all slides at once.')
        })
      }
    ),
    tool(
      safe(async ({ artifact_id, query, limit }, cfg) => compact(await read(taskOf(cfg), artifact_id, (doc) => findIn(doc, query, limit)))),
      {
        name: 'office_find',
        description:
          'Find exact text (case-sensitive, literal) in an Office artifact. Returns where it is (slide, paragraph ref or cell) with the surrounding text. Use it to copy the exact wording before office_replace.',
        schema: z.object({ artifact_id: idArg, query: z.string().min(1), limit: z.number().int().min(1).max(100).optional() })
      }
    ),
    tool(
      safe(async ({ artifact_id, edits }, cfg) =>
        change(
          taskOf(cfg),
          artifact_id,
          async (doc) => {
            const { replaced, report } = await replaceText(doc, edits);

            return [`${replaced} replacement${replaced === 1 ? '' : 's'}:`, ...report];
          },
          undefined,
          { actor: actorFor(cfg) }
        )
      ),
      {
        name: 'office_replace',
        description:
          'Replace exact text in a PowerPoint artifact and keep its formatting. Each find must be the exact wording (check with office_find) and must occur once, unless you set all: true or, for pptx, name the slide. All edits apply together or not at all. For Excel use xlsx_write; for slides, shapes, notes or tables use pptx_edit, and to redo a whole slide use pptx_replace_slide.',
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
    ),
    tool(
      safe(async ({ artifact_id, edits }, cfg) => {
        const theme = await themeOfDeck(target(taskOf(cfg), artifact_id).bytes);

        return change(taskOf(cfg), artifact_id, (doc) => [compact(editDeck(doc, edits, (p) => inFolders(cfg, p), theme))], undefined, { actor: actorFor(cfg) });
      }),
      {
        name: 'pptx_edit',
        description:
          "Change a PowerPoint artifact with 1-32 structured edits, applied together or not at all. The deck lives in the app's artifact store, not as a file on disk in the workspace, so never use shell commands or unsandboxed access to find or edit it. Slides are numbered from 1, as the user sees them, and a number after a delete or insert shifts. Ops: " +
          'replace_text {shape, text} (whole shape; \\n starts a paragraph); set_paragraphs {shape, paragraphs:[{runs:[{text}], bullet?}]}; find_replace {query, replacement, shape?, slide?, caseSensitive?}; ' +
          'add_slide {index?, layout?}; duplicate_slide {slide, after?}; delete_slide {slide}; move_slide {slide, index or after or before}; ' +
          'add_text_box {slide, name, rect, text, style?}; add_shape {slide, name, rect, geometry, fill?}; add_image_file {slide, name, rect, path} (a png/jpg/gif in the workspace); set_notes {slide, text}; ' +
          'add_comment {slide, author, text}; reply_comment {comment, author, text}; resolve_comment {comment, resolved?}; insert_table_row / delete_table_row / insert_table_column / delete_table_column {shape + row or column index, position, cells?}. ' +
          "To stay on the deck's theme, write colors as bg, panel, text, muted, accent or accent2 (fill, or style.color) and give style.role heading, body or muted instead of a font. " +
          'Shape ids come from office_outline or office_read. Rectangles are in points (a slide is usually 720 x 405). Put a bullet list in one shape with set_paragraphs and bullet: true. add_slide makes an empty slide: add text boxes to it. For wording changes prefer office_replace.',
        schema: z.object({ artifact_id: idArg, edits: z.array(z.record(z.string(), z.unknown())).min(1).max(32) })
      }
    ),
    tool(
      safe(async ({ artifact_id, slide, spec, theme, brand, insert }, cfg) => replaceOne(taskOf(cfg), artifact_id, slide, spec, cfg, { theme, brand, insert })),
      {
        name: 'pptx_replace_slide',
        description:
          "Redo one slide of a PowerPoint artifact, or insert a new one (insert: true puts it before that number; one past the end appends), from a slide spec, the same fields as a slide in office_create, designed by the deck's theme. Use it to fix or redesign a slide (a crowded layout, bullets that should be a chart, table or big numbers) instead of placing shapes by hand with pptx_edit. " +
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
    ),
    tool(
      safe(async ({ artifact_id, sheet, cells }, cfg) =>
        change(taskOf(cfg), artifact_id, (doc) => [compact(writeCells(doc, sheet, cells))], { sheet, cells }, { actor: actorFor(cfg) })
      ),
      {
        name: 'xlsx_write',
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
    )
  ];
}
