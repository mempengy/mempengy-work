import { z } from 'zod'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { buildDeck, LAYOUTS, type SlideSpec } from './pptx'
import { lintDeck } from './deck-lint'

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

/** A slide as the agent writes it: the picture is a workspace path, not bytes. */
export type DeckSlide = z.infer<typeof slideSchema>

export interface DeckDoc {
  title?: string
  theme?: string
  slides: DeckSlide[]
}

/** The editable source of a deck, kept beside it: deck/q3.pptx has deck/q3.deck.json. */
export const sidecarOf = (pptxPath: string) => pptxPath.replace(/\.pptx$/i, '') + '.deck.json'

export function loadDeck(pptxPath: string): DeckDoc {
  const side = sidecarOf(pptxPath)
  if (!existsSync(side)) throw new Error(`${pptxPath} has no editable source (${side}). Only decks made with write_pptx can be edited; use write_pptx to make it again.`)
  const doc = JSON.parse(readFileSync(side, 'utf8')) as DeckDoc
  if (!Array.isArray(doc.slides)) throw new Error(`${side} is not a deck file.`)
  return doc
}

/** Checks the deck, builds the .pptx, saves the source beside it, and returns the lint warnings. `resolveImage` maps a workspace path to a safe absolute one. */
export async function saveDeck(pptxPath: string, doc: DeckDoc, resolveImage: (p: string) => string): Promise<string[]> {
  const specs: SlideSpec[] = doc.slides.map((sl, i) => {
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
  const bytes = await buildDeck({ title: doc.title, theme: doc.theme, slides: specs })
  mkdirSync(dirname(pptxPath), { recursive: true })
  writeFileSync(pptxPath, bytes)
  writeFileSync(sidecarOf(pptxPath), JSON.stringify(doc, null, 2))
  return lintDeck(doc.slides)
}

export const editOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('update'), slide: z.number().int().min(1).describe('1-based slide number.'), set: slideSchema.partial().describe('Only the fields to change. Send null-like empties as [] or "" to clear.') }),
  z.object({ op: z.literal('insert'), at: z.number().int().min(1).describe('The new slide becomes this number; later slides move down.'), slide: slideSchema }),
  z.object({ op: z.literal('delete'), slide: z.number().int().min(1) }),
  z.object({ op: z.literal('move'), from: z.number().int().min(1), to: z.number().int().min(1) })
])
export type EditOp = z.infer<typeof editOp>

/** Applies the edits in order to a copy of the deck. Throws on a slide number that does not exist. */
export function applyEdits(doc: DeckDoc, ops: EditOp[]): DeckDoc {
  const slides = doc.slides.map((s) => ({ ...s }))
  const need = (n: number, max = slides.length) => {
    if (n < 1 || n > max) throw new Error(`There is no slide ${n}; the deck has ${slides.length}.`)
    return n - 1
  }
  for (const o of ops) {
    if (o.op === 'update') slides[need(o.slide)] = { ...slides[o.slide - 1], ...o.set }
    else if (o.op === 'insert') slides.splice(need(o.at, slides.length + 1), 0, o.slide)
    else if (o.op === 'delete') slides.splice(need(o.slide), 1)
    else {
      const [m] = slides.splice(need(o.from), 1)
      slides.splice(need(o.to, slides.length + 1), 0, m)
    }
  }
  if (!slides.length) throw new Error('A deck needs at least one slide.')
  return { ...doc, slides }
}
