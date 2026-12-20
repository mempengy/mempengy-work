import { existsSync, readFileSync, statSync } from 'node:fs'
import { z } from 'zod'
import { DocumentToolError, openDocument, openDocx } from '@betteroffice/agents'
import { renderDocxPage } from '@betteroffice/agents/render'
import type { OfficeFormat } from '../../shared/ipc'
import { buildDeck, LAYOUTS, THEMES, type SlideSpec } from './pptx'
import { lintDeck } from './deck-lint'
import { writeDocx, writeXlsx } from './documents'

/**
 * Word, Excel and PowerPoint files as the agent works on them. Files are made by the generators we already had (they know our
 * slide layouts and themes) and read and changed by Better Office's agent SDK. Every function here takes the file's bytes and gives
 * bytes back: the store, not an open session, is the source of truth, so a call opens the file, does its work and closes it.
 */

// ---- making files ----

export const slideSchema = z.object({
  layout: z.enum(LAYOUTS),
  title: z.string().optional(),
  subtitle: z.string().optional(),
  bullets: z.array(z.string()).max(8).optional().describe('One line each. Start a line with two spaces for a sub-point. On a chart slide, up to 4 short takeaways shown beside the chart.'),
  leftTitle: z.string().optional(),
  left: z.array(z.string()).max(7).optional(),
  rightTitle: z.string().optional(),
  right: z.array(z.string()).max(7).optional(),
  rows: z.array(z.array(z.string())).max(16).optional(),
  chart: z.object({ type: z.enum(['bar', 'column', 'line', 'pie', 'doughnut']), labels: z.array(z.string()).min(1).max(24), series: z.array(z.object({ name: z.string(), values: z.array(z.number()) })).min(1).max(6) }).optional(),
  image: z.string().optional().describe('Path of a png/jpg/gif in the workspace.'),
  stats: z.array(z.object({ value: z.string(), label: z.string() })).min(2).max(4).optional().describe('For kpi: big numbers like {value:"$4.2M", label:"Q3 revenue, +18% YoY"}.'),
  caption: z.string().optional(),
  quote: z.string().optional(),
  attribution: z.string().optional(),
  notes: z.string().optional().describe('Speaker notes for this slide.')
})
export type DeckSlide = z.infer<typeof slideSchema>

export const sheetSchema = z.object({ name: z.string(), rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))) })

export interface NewOffice {
  format: OfficeFormat
  title: string
  theme?: string
  slides?: DeckSlide[]
  markdown?: string
  sheets?: z.infer<typeof sheetSchema>[]
}

/** The bytes of a new file, and problems the agent should fix. `resolveImage` maps a workspace path to a safe absolute one. */
export async function createOffice(input: NewOffice, resolveImage: (p: string) => string): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  if (input.format === 'docx') {
    if (!input.markdown?.trim()) throw new Error('A Word file needs markdown.')
    return { bytes: new Uint8Array(await writeDocx(input.markdown)), warnings: [] }
  }
  if (input.format === 'xlsx') {
    if (!input.sheets?.length) throw new Error('An Excel file needs sheets.')
    return { bytes: new Uint8Array(await writeXlsx(input.sheets)), warnings: [] }
  }
  const slides = input.slides
  if (!slides?.length) throw new Error('A PowerPoint file needs slides.')
  if (input.theme && !(input.theme in THEMES)) throw new Error(`Unknown theme "${input.theme}". Themes: ${Object.keys(THEMES).join(', ')}.`)
  const specs: SlideSpec[] = slides.map((sl, i) => {
    const at = `Slide ${i + 1}${sl.title ? ` ("${sl.title}")` : ''}`
    const { image, ...rest } = sl
    const spec: SlideSpec = { ...rest }
    if (image) {
      const img = resolveImage(image)
      const mime = /\.png$/i.test(img) ? 'image/png' : /\.jpe?g$/i.test(img) ? 'image/jpeg' : /\.gif$/i.test(img) ? 'image/gif' : null
      if (!mime) throw new Error(`${at}: ${image} must be a png, jpg or gif picture.`)
      if (!existsSync(img)) throw new Error(`${at}: no picture at ${image}.`)
      if (statSync(img).size > 10_000_000) throw new Error(`${image} is larger than 10 MB.`)
      spec.image = { data: readFileSync(img), mime }
    }
    if (sl.chart?.series.some((x) => x.values.length !== sl.chart!.labels.length)) throw new Error(`${at}: every chart series needs one value per label (${sl.chart.labels.length}).`)
    return spec
  })
  const bytes = await buildDeck({ title: input.title, theme: input.theme, slides: specs })
  return { bytes: new Uint8Array(bytes), warnings: lintDeck(slides) }
}

// ---- opening files ----

/** Runs `fn` on the opened file and always closes it. */
export async function withDocument<T>(bytes: Uint8Array, format: OfficeFormat, fn: (doc: Awaited<ReturnType<typeof openDocument>>) => Promise<T> | T): Promise<T> {
  const doc = await openDocument(bytes, { format, name: `file.${format}` })
  try {
    return await fn(doc)
  } finally {
    doc.close()
  }
}

/** Position markers the engine puts in its Markdown so edits can be traced; they mean nothing to a reader. */
export const stripAnchors = (md: string): string => md.replace(/<!-- (?:pptx|docx|xlsx)-[a-z]+(?::\d+|[^>]*)? -->\n?/g, '').replace(/\n{3,}/g, '\n\n').trim()

/** A plain-text rendering of the file: what search, the artifact list and `artifact_read` show. Empty when the engine cannot read it. */
export async function textOf(bytes: Uint8Array, format: OfficeFormat): Promise<string> {
  try {
    return await withDocument(bytes, format, async (doc) => {
      const r = await doc.exportMarkdown()
      return r.ok ? stripAnchors(r.content.markdown) : ''
    })
  } catch {
    return ''
  }
}

/** Errors from the SDK say what to do next; pass those on as they are. */
export const explain = (e: unknown): Error => (e instanceof DocumentToolError ? new Error(`${e.message}${e.code ? ` (${e.code})` : ''}`) : e instanceof Error ? e : new Error(String(e)))

/** The most matches the engine returns for one search. */
const MAX_MATCHES = 100
const MAX_JSON = 24_000
/** JSON for the model, cut at a size that cannot flood its context. */
export function compact(value: unknown): string {
  const s = JSON.stringify(value)
  return s.length > MAX_JSON ? `${s.slice(0, MAX_JSON)}\n[Output cut at ${MAX_JSON} characters. Ask for a smaller range with offset and limit.]` : s
}

// ---- reading ----

export type Doc = Awaited<ReturnType<typeof openDocument>>
type PptxDoc = Extract<Doc, { format: 'pptx' }>
type XlsxDoc = Extract<Doc, { format: 'xlsx' }>
type DocxDoc = Extract<Doc, { format: 'docx' }>

/** The engine's ids for every slide, in order. */
function slideIds(doc: PptxDoc): string[] {
  const ids: string[] = []
  // The engine returns at most 100 slides a page.
  for (let offset = 0; ; offset += 100) {
    const page = doc.outline({ offset, limit: 100, shapeLimit: 1 }).slides
    ids.push(...page.map((s) => s.id))
    if (page.length < 100) break
  }
  return ids
}

/** "Slide 2" as the user says it, to the engine's slide id. Numbers alone are ambiguous to the engine, so the id comes from the outline. */
export function slideId(doc: PptxDoc, n: number): string {
  const ids = slideIds(doc)
  if (!ids[n - 1]) throw new Error(`There is no slide ${n}; the deck has ${ids.length}.`)
  return ids[n - 1]
}

export interface Preview { png: Uint8Array; page: number; pageCount: number; width: number; height: number; warnings: string[] }

/** A picture of one slide (pptx) or page (docx), 1-based, as the user would see it. Excel has no page view. */
export async function previewOf(bytes: Uint8Array, format: OfficeFormat, page: number, scale = 0.75): Promise<Preview> {
  if (format === 'xlsx') throw new Error('Excel files have no page view. Use office_read with a range to see the cells.')
  if (format === 'docx') {
    const doc = await openDocx(bytes, { name: 'file.docx', renderer: renderDocxPage } as never)
    try {
      const r = await doc.render(page)
      return { ...r, warnings: r.warnings ?? [] }
    } finally {
      doc.close()
    }
  }
  return withDocument(bytes, 'pptx', async (d) => {
    const doc = d as PptxDoc
    const ids = slideIds(doc)
    if (!ids[page - 1]) throw new Error(`There is no slide ${page}; the deck has ${ids.length}.`)
    const r = await doc.preview(ids[page - 1], { scale })
    return { ...r, page, pageCount: ids.length, warnings: r.warnings ?? [] }
  })
}

export interface OutlineArgs { offset?: number; limit?: number; sheet?: string }

/** The structure of the file: slides and shapes, Word paragraphs with refs, or sheets and their used ranges. */
export function outlineOf(doc: Doc, a: OutlineArgs): unknown {
  if (doc.format === 'pptx') return { ...doc.overview(), outline: (doc as PptxDoc).outline({ offset: a.offset, limit: a.limit ?? 20, shapeLimit: 12 }) }
  if (doc.format === 'docx') return { ...doc.overview(), paragraphs: (doc as DocxDoc).list({ offset: a.offset, limit: a.limit ?? 60 }) }
  return { ...doc.overview(), outline: (doc as XlsxDoc).outline({ offset: a.offset, limit: a.limit, sheet: a.sheet }) }
}

export interface ReadArgs { slide?: number; ref?: string; sheet?: string; range?: string; start?: number; length?: number }

/** One part of the file in detail: a slide with its shapes and runs, a Word paragraph, or a block of cells. */
export function readPart(doc: Doc, a: ReadArgs): unknown {
  if (doc.format === 'pptx') {
    const d = doc as PptxDoc
    if (!a.slide) throw new Error('Say which slide to read (slide: 1-based number).')
    return d.readSlide({ slide: slideId(d, a.slide) })
  }
  if (doc.format === 'docx') {
    if (!a.ref) throw new Error('Say which paragraph to read (ref from office_outline or office_find, like "p12").')
    return (doc as DocxDoc).read(a.ref, { start: a.start, length: a.length })
  }
  if (!a.range) throw new Error('Say which cells to read (range like "A1:D20", and sheet if there are several).')
  const d = doc as XlsxDoc
  const sheet = a.sheet ?? d.outline({ limit: 1 }).items[0]?.name
  return d.readCells({ sheet, range: a.range })
}

/** Literal search: where the text is, with some context. */
export function findIn(doc: Doc, query: string, limit = 20): unknown {
  const r = doc.grep({ query, limit } as never) as { matches: Record<string, unknown>[] }
  return { ...r, matches: r.matches.map(({ match: _match, ...m }) => m) }
}

// ---- changing ----

export interface Replacement { find: string; replace: string; slide?: number; all?: boolean }

/**
 * Exact text replacements. A PowerPoint file uses the engine's find and replace; a Word file stages each as a proposal and accepts it.
 * A phrase that occurs more than once is refused unless `all`, so a vague phrase cannot change the wrong place.
 */
export async function replaceText(doc: Doc, edits: Replacement[]): Promise<{ replaced: number; report: string[] }> {
  if (doc.format === 'xlsx') throw new Error('Excel cells are changed with xlsx_write.')
  const report: string[] = []
  let replaced = 0
  if (doc.format === 'pptx') {
    const d = doc as PptxDoc
    for (const e of edits) {
      const count = (d.grep({ query: e.find, limit: MAX_MATCHES } as never) as { matches: { slide: number }[] }).matches.filter((m) => !e.slide || m.slide === e.slide).length
      if (count === 0) throw new Error(`"${e.find}" was not found${e.slide ? ` on slide ${e.slide}` : ''}. Use office_find to see the exact text.`)
      if (count > 1 && !e.all) throw new Error(`"${e.find}" occurs ${count} times${e.slide ? ` on slide ${e.slide}` : ''}. Add more of the surrounding text, give a slide, or set all: true.`)
    }
    const steps = edits.map((e) => ({ op: 'find_replace' as const, query: e.find, replacement: e.replace, caseSensitive: true, ...(e.slide ? { slide: slideId(d, e.slide) } : {}) }))
    const receipt = d.edit({ version: d.overview().version, edits: steps as never }) as { results: { replacements?: number }[] }
    receipt.results.forEach((r, i) => {
      replaced += r.replacements ?? 0
      report.push(`"${edits[i].find}" → "${edits[i].replace}": ${r.replacements ?? 0}`)
    })
    return { replaced, report }
  }
  const d = doc as DocxDoc
  for (const e of edits) {
    const g = d.grep({ query: e.find, limit: MAX_MATCHES } as never) as { matches: { match: string }[] }
    if (g.matches.length === 0) throw new Error(`"${e.find}" was not found. Use office_find to see the exact text.`)
    if (g.matches.length > 1 && !e.all) throw new Error(`"${e.find}" occurs ${g.matches.length} times. Add more of the surrounding text, or set all: true.`)
    const p = d.propose({ author: 'Mempengy', edits: g.matches.map((m) => ({ match: m.match, newText: e.replace })) } as never)
    await d.accept(p.id)
    replaced += g.matches.length
    report.push(`"${e.find}" → "${e.replace}": ${g.matches.length}`)
  }
  return { replaced, report }
}

/** Structured PowerPoint edits (slides, shapes, notes, tables, comments): the engine's own batch, applied together or not at all. */
export function editDeck(doc: Doc, edits: unknown[]): unknown {
  if (doc.format !== 'pptx') throw new Error('pptx_edit works on PowerPoint files only.')
  const d = doc as PptxDoc
  // Slide numbers are what the agent sees; the engine wants ids.
  const fixed = edits.map((e) => {
    if (typeof e !== 'object' || e === null) return e
    const o = { ...(e as Record<string, unknown>) }
    for (const k of ['slide', 'after', 'before'] as const) if (typeof o[k] === 'number' && (k === 'slide' || o.op === 'move_slide' || o.op === 'duplicate_slide')) o[k] = slideId(d, o[k] as number)
    return o
  })
  return d.edit({ version: d.overview().version, edits: fixed as never })
}

export interface CellWrite { cell: string; value?: string | number | boolean | null; formula?: string }

/** Writes single cells; a formula is given with its leading "=". */
export function writeCells(doc: Doc, sheet: string | undefined, cells: CellWrite[]): unknown {
  if (doc.format !== 'xlsx') throw new Error('xlsx_write works on Excel files only.')
  const d = doc as XlsxDoc
  const name = sheet ?? d.outline({ limit: 1 }).items[0]?.name
  // Strings in `values` are literal text; a formula goes in its own matrix.
  const edits = cells.map((c) => (c.formula ? { range: c.cell, formulas: [[c.formula.startsWith('=') ? c.formula : `=${c.formula}`]] } : { range: c.cell, values: [[c.value ?? null]] }))
  return d.writeRanges({ version: d.overview().version, sheet: name, edits } as never)
}
