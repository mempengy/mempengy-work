import { tool } from 'langchain'
import { z } from 'zod'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { buildDeck, LAYOUTS, THEMES, type SlideSpec } from './pptx'
import { extractText, kindOf, MAX_FILE, writeDocx, writeXlsx } from './documents'
import { errorMessage } from '../../shared/errors'

const MAX_CHARS = 60_000

/** A path the agent gave, made safe: inside the workspace after links are followed. */
export function inWorkspace(workspace: string, p: string): string {
  if (!workspace) throw new Error('No folder is open.')
  const root = realpathSync(workspace)
  const abs = resolve(root, isAbsolute(p) && !p.startsWith(root) ? '.' + p : p)
  const rel = relative(root, abs)
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('That path is outside the folder you are working in.')
  // Follow links on the part that exists, so a link inside the folder cannot lead out of it.
  let probe = abs
  while (!existsSync(probe) && probe !== root) probe = dirname(probe)
  const real = realpathSync(probe)
  const back = relative(root, real)
  if (back.startsWith('..') || isAbsolute(back)) throw new Error('That path is outside the folder you are working in.')
  return abs
}

const wsOf = (cfg: any): string => String(cfg?.configurable?.workspace ?? '')

const safe = (f: (a: any, cfg: any) => Promise<string>) => async (a: any, cfg: any): Promise<string> => {
  try {
    return await f(a, cfg)
  } catch (e) {
    return `Error: ${errorMessage(e)}`
  }
}

/** Open PDF and Office files, and make Word and Excel files, inside the workspace. */
export function documentTools() {
  return [
    tool(
      safe(async ({ path, offset }: { path: string; offset?: number }, cfg) => {
        const abs = inWorkspace(wsOf(cfg), path)
        const kind = kindOf(abs)
        if (!kind) throw new Error('Supported files: .pdf, .docx, .xlsx, .pptx. Use read_file for text files.')
        if (!existsSync(abs)) throw new Error(`No file at ${path}.`)
        if (statSync(abs).size > MAX_FILE) throw new Error('That file is larger than 30 MB.')
        const text = await extractText(readFileSync(abs), kind)
        const from = offset ?? 0
        const more = text.length > from + MAX_CHARS ? `\n[Showing characters ${from}-${from + MAX_CHARS} of ${text.length}. Call again with offset ${from + MAX_CHARS} for more.]` : ''
        return text.slice(from, from + MAX_CHARS) + more
      }),
      {
        name: 'read_document',
        description: 'Read the text of a PDF, Word (.docx), Excel (.xlsx) or PowerPoint (.pptx) file in the workspace. Word headings come back as # lines and tables as rows; Excel comes back as tab-separated rows per sheet with formulas shown; slides are numbered with their notes; PDF pages are numbered. Pictures are not read. Long files continue with offset.',
        schema: z.object({ path: z.string().describe('Path of the file, relative to the workspace.'), offset: z.number().int().min(0).optional() })
      }
    ),
    tool(
      safe(async ({ path, markdown }: { path: string; markdown: string }, cfg) => {
        const abs = inWorkspace(wsOf(cfg), path.endsWith('.docx') ? path : path + '.docx')
        mkdirSync(dirname(abs), { recursive: true })
        writeFileSync(abs, await writeDocx(markdown))
        return `Wrote ${relative(realpathSync(wsOf(cfg)), abs)} (${markdown.length} characters of content).`
      }),
      {
        name: 'write_docx',
        description: 'Create a Word (.docx) file in the workspace from Markdown: headings (#), paragraphs, bullet and numbered lists, tables, **bold**, *italic* and `code`. Use it when the user wants a Word file to send or print; for reading and editing together, use an artifact. Replaces a file with the same name.',
        schema: z.object({ path: z.string().describe('Where to save it, relative to the workspace, like reports/summary.docx.'), markdown: z.string().min(1) })
      }
    ),
    tool(
      safe(async ({ path, title, theme, slides }: { path: string; title?: string; theme?: string; slides: any[] }, cfg) => {
        const ws = wsOf(cfg)
        const abs = inWorkspace(ws, path.endsWith('.pptx') ? path : path + '.pptx')
        const specs: SlideSpec[] = slides.map((sl) => {
          const { image, chart, ...rest } = sl
          const spec: SlideSpec = { ...rest, chart }
          if (image) {
            const img = inWorkspace(ws, image)
            const mime = /\.png$/i.test(img) ? 'image/png' : /\.jpe?g$/i.test(img) ? 'image/jpeg' : /\.gif$/i.test(img) ? 'image/gif' : null
            if (!mime) throw new Error(`Slide "${sl.title ?? ''}": ${image} must be a png, jpg or gif picture.`)
            if (!existsSync(img)) throw new Error(`Slide "${sl.title ?? ''}": no picture at ${image}.`)
            if (statSync(img).size > 10_000_000) throw new Error(`${image} is larger than 10 MB.`)
            spec.image = { data: readFileSync(img), mime }
          }
          if (chart?.series?.some((x: any) => x.values.length !== chart.labels.length)) throw new Error(`Slide "${sl.title ?? ''}": every chart series needs one value per label (${chart.labels.length}).`)
          return spec
        })
        mkdirSync(dirname(abs), { recursive: true })
        writeFileSync(abs, await buildDeck({ title, theme, slides: specs }))
        return `Wrote ${relative(realpathSync(ws), abs)}: ${specs.length} slides, theme ${theme ?? 'clean'}.`
      }),
      {
        name: 'write_pptx',
        description:
          'Create a PowerPoint (.pptx) deck in the workspace. You give the content and a layout per slide; the theme handles design. Layouts: title (title, subtitle), section (title, subtitle), bullets (title, bullets), two_column (title, leftTitle, left, rightTitle, right), table (title, rows with a header first), chart (title, chart {type bar|column|line|pie|doughnut, labels, series[{name, values}]}), image (title, image path of a png/jpg in the workspace, caption), quote (quote, attribution), closing (title, subtitle). Good decks: one idea per slide, a headline that states the point ("Revenue grew 18% in Q3", not "Revenue"), at most 5 short bullets (under 12 words), numbers in a chart or table instead of prose, a section slide between parts, and speaker notes (notes) for the detail you would otherwise cram onto the slide. Start with a title slide, end with a closing slide. Themes: clean (default, white), midnight (dark, for talks), paper (warm, serif). Replaces a file with the same name.',
        schema: z.object({
          path: z.string().describe('Where to save it, relative to the workspace, like deck/q3-review.pptx.'),
          title: z.string().optional().describe('The document title, shown in file properties.'),
          theme: z.enum(Object.keys(THEMES) as [string, ...string[]]).optional(),
          slides: z
            .array(
              z.object({
                layout: z.enum(LAYOUTS),
                title: z.string().optional(),
                subtitle: z.string().optional(),
                bullets: z.array(z.string()).max(8).optional().describe('One line each. Start a line with two spaces for a sub-point.'),
                leftTitle: z.string().optional(),
                left: z.array(z.string()).max(7).optional(),
                rightTitle: z.string().optional(),
                right: z.array(z.string()).max(7).optional(),
                rows: z.array(z.array(z.string())).max(16).optional(),
                chart: z.object({ type: z.enum(['bar', 'column', 'line', 'pie', 'doughnut']), labels: z.array(z.string()).min(1).max(24), series: z.array(z.object({ name: z.string(), values: z.array(z.number()) })).min(1).max(6) }).optional(),
                image: z.string().optional(),
                caption: z.string().optional(),
                quote: z.string().optional(),
                attribution: z.string().optional(),
                notes: z.string().optional().describe('Speaker notes for this slide.')
              })
            )
            .min(1)
            .max(60)
        })
      }
    ),
    tool(
      safe(async ({ path, sheets }: { path: string; sheets: { name: string; rows: (string | number | boolean | null)[][] }[] }, cfg) => {
        const abs = inWorkspace(wsOf(cfg), path.endsWith('.xlsx') ? path : path + '.xlsx')
        mkdirSync(dirname(abs), { recursive: true })
        writeFileSync(abs, await writeXlsx(sheets))
        return `Wrote ${relative(realpathSync(wsOf(cfg)), abs)} with ${sheets.length} sheet${sheets.length === 1 ? '' : 's'}.`
      }),
      {
        name: 'write_xlsx',
        description: 'Create an Excel (.xlsx) file in the workspace. Each sheet is a list of rows; the first row is the bold header. Numbers stay numbers. A text cell that starts with = is a formula, like "=SUM(B2:B9)". Replaces a file with the same name.',
        schema: z.object({
          path: z.string().describe('Where to save it, relative to the workspace.'),
          sheets: z.array(z.object({ name: z.string(), rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))) })).min(1).max(20)
        })
      }
    )
  ]
}


