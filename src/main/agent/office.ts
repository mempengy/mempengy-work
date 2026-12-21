import { existsSync, readFileSync, statSync } from 'node:fs'
import { z } from 'zod'
import { attachPptx, DocumentToolError, openDocument } from '@betteroffice/agents'
import { initWasm, openPresentation } from '@betteroffice/pptx-native'
import type { OfficeFormat } from '../../shared/ipc'
import type { CellWrite, SlideSpot } from '../../shared/office'
import { buildBlankDeck, buildDeck, LAYOUTS, THEMES, type SlideSpec } from './pptx'
import { lintDeck } from './deck-lint'
import { writeXlsx } from './documents'

/**
 * Excel and PowerPoint files as the agent works on them. Files are made by the generators we already had (they know our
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
  sheets?: z.infer<typeof sheetSchema>[]
}

/** A workspace picture's bytes. `at` says where it was asked for, to start error messages with. */
function readImage(resolveImage: (p: string) => string, path: string, at: string, maxBytes: number): { data: Buffer; mime: 'image/png' | 'image/jpeg' | 'image/gif' } {
  const img = resolveImage(path)
  const mime = /\.png$/i.test(img) ? 'image/png' : /\.jpe?g$/i.test(img) ? 'image/jpeg' : /\.gif$/i.test(img) ? 'image/gif' : null
  if (!mime) throw new Error(`${at}: ${path} must be a png, jpg or gif picture.`)
  if (!existsSync(img)) throw new Error(`${at}: no picture at ${path}.`)
  if (statSync(img).size > maxBytes) throw new Error(`${path} is larger than ${Math.floor(maxBytes / 1_000_000)} MB.`)
  return { data: readFileSync(img), mime }
}

/** The bytes of a new file, and problems the agent should fix. `resolveImage` maps a workspace path to a safe absolute one. */
export async function createOffice(input: NewOffice, resolveImage: (p: string) => string): Promise<{ bytes: Uint8Array; warnings: string[] }> {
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
      spec.image = readImage(resolveImage, image, at, 10_000_000)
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

type Deck = ReturnType<ReturnType<typeof openPresentation>['snapshot']>

/**
 * Runs `fn` on a copy of the presentation an editor has open, built from the file the editor opened (`seed`) and its current state.
 * `update` holds only what `fn` changed, for the editor to merge in, and `at` says where that was.
 */
export async function withReplica<T>(seed: Uint8Array, state: Uint8Array, fn: (doc: Doc) => Promise<T> | T): Promise<{ out: Uint8Array; result: T; update: Uint8Array; at?: SlideSpot }> {
  await initWasm()
  const handle = openPresentation(seed, { initialUpdate: state })
  const doc = attachPptx(handle, { name: 'file.pptx' })
  try {
    const before = handle.encodeStateVector()
    const deck = handle.snapshot()
    const result = await fn(doc as Doc)
    return { out: await doc.export(), result, update: handle.encodeStateAsUpdate(before), at: changedSpot(deck, handle.snapshot()) }
  } finally {
    doc.close()
    handle.dispose()
  }
}

/** The last shape that is new or different, or else just the slide that changed. */
function changedSpot(before: Deck, after: Deck): SlideSpot | undefined {
  let spot: SlideSpot | undefined
  for (const slide of after.slides) {
    const old = before.slides.find((s) => s.id === slide.id)
    if (old && JSON.stringify(old) === JSON.stringify(slide)) continue
    const shapes = new Map(old?.shapes.map((s) => [s.id, JSON.stringify(s)]))
    const shape = slide.shapes.filter((s) => shapes.get(s.id) !== JSON.stringify(s)).at(-1)
    spot = { slideId: slide.id, ...(shape && { shapeId: shape.id }) }
  }
  return spot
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

/** An empty file of each kind, for the user's "new" menu. The deck has one empty title slide, so the editor has something to click into. */
export async function blankOffice(format: OfficeFormat): Promise<Uint8Array> {
  if (format === 'xlsx') return writeXlsx([{ name: 'Sheet1', rows: [[]] }] as never)
  return buildBlankDeck()
}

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

/** A picture of one slide, 1-based, as the user would see it. Excel has no page view. */
export async function previewOf(bytes: Uint8Array, format: OfficeFormat, page: number, scale = 0.75): Promise<Preview> {
  if (format === 'xlsx') throw new Error('Excel files have no page view. Use office_read with a range to see the cells.')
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
 * Exact text replacements. The engine's find and replace.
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
  throw new Error('office_replace works on PowerPoint files only.')
}

/** Structured PowerPoint edits (slides, shapes, notes, tables, comments): the engine's own batch, applied together or not at all. */
export function editDeck(doc: Doc, edits: unknown[], resolveImage: (p: string) => string): unknown {
  if (doc.format !== 'pptx') throw new Error('pptx_edit works on PowerPoint files only.')
  const d = doc as PptxDoc
  // Slide numbers are what the agent sees; the engine wants ids.
  const fixed = edits.map((e, i) => {
    if (typeof e !== 'object' || e === null) return e
    const o = { ...(e as Record<string, unknown>) }
    for (const k of ['slide', 'after', 'before'] as const) if (typeof o[k] === 'number' && (k === 'slide' || o.op === 'move_slide' || o.op === 'duplicate_slide')) o[k] = slideId(d, o[k] as number)
    // The engine takes picture bytes only; reading them from a path is ours to do.
    if (o.op === 'add_image_file') {
      const { path, ...shape } = o
      if (typeof path !== 'string') throw new Error(`Edit ${i + 1}: add_image_file needs a path.`)
      // 8 MiB is the engine's own limit on a picture.
      const { data, mime } = readImage(resolveImage, path, `Edit ${i + 1}`, 8 * 1024 * 1024)
      return { ...shape, op: 'add_image', contentType: mime, base64: data.toString('base64') }
    }
    return o
  })
  return d.edit({ version: d.overview().version, edits: fixed as never })
}

/** The sheet a write without a sheet name goes to. */
export const firstSheet = (doc: Doc): string => (doc as XlsxDoc).outline({ limit: 1 }).items[0]?.name

/** Writes single cells; a formula is given with its leading "=". */
export function writeCells(doc: Doc, sheet: string | undefined, cells: CellWrite[]): unknown {
  if (doc.format !== 'xlsx') throw new Error('xlsx_write works on Excel files only.')
  const d = doc as XlsxDoc
  const name = sheet ?? firstSheet(d)
  // Strings in `values` are literal text; a formula goes in its own matrix.
  const edits = cells.map((c) => (c.formula ? { range: c.cell, formulas: [[c.formula.startsWith('=') ? c.formula : `=${c.formula}`]] } : { range: c.cell, values: [[c.value ?? null]] }))
  return d.writeRanges({ version: d.overview().version, sheet: name, edits } as never)
}
