import PptxGenJS from 'pptxgenjs'
import { dropDanglingParts } from '../../shared/ooxml'

export const LAYOUTS = ['title', 'section', 'bullets', 'two_column', 'table', 'chart', 'image', 'quote', 'kpi', 'closing'] as const
export type Layout = (typeof LAYOUTS)[number]

export interface SlideSpec {
  layout: Layout
  title?: string
  subtitle?: string
  /** One line each. Two leading spaces make a sub-point. */
  bullets?: string[]
  left?: string[]
  right?: string[]
  leftTitle?: string
  rightTitle?: string
  /** First row is the header. */
  rows?: string[][]
  chart?: { type: 'bar' | 'column' | 'line' | 'pie' | 'doughnut'; labels: string[]; series: { name: string; values: number[] }[] }
  /** Bytes and mime of a picture, already read by the caller. */
  image?: { data: Buffer; mime: string }
  /** Big numbers for the kpi layout, 2 to 4 of them. */
  stats?: { value: string; label: string }[]
  caption?: string
  quote?: string
  attribution?: string
  notes?: string
}

export interface Theme {
  bg: string
  panel: string
  text: string
  muted: string
  accent: string
  accent2: string
  heading: string
  body: string
  dark: boolean
}

export const THEMES: Record<string, Theme> = {
  // Quiet and neutral: white, ink text, one blue accent.
  clean: { bg: 'FFFFFF', panel: 'F3F5F8', text: '1B2430', muted: '6B7686', accent: '2F6FED', accent2: '12B5A4', heading: 'Calibri', body: 'Calibri', dark: false },
  // Dark, for talks.
  midnight: { bg: '0F1722', panel: '1A2535', text: 'F2F5F9', muted: '9AA7B8', accent: '5AA9FF', accent2: 'FFB454', heading: 'Calibri', body: 'Calibri', dark: true },
  // Warm paper, serif headings.
  paper: { bg: 'FBF7F0', panel: 'F0E9DC', text: '2B2620', muted: '7A7062', accent: 'B4491F', accent2: '3C7A6B', heading: 'Georgia', body: 'Calibri', dark: false }
}

// ---- plain templates ----
// The layouts a user picks from in the editor ("New slide with layout"). White page, black and grey text, real placeholders, no shapes:
// the user adds the look. Every deck carries them, whatever theme the agent used for its own slides.
const INK = '111111'
const SOFT = '6B6B6B'
const FONT = 'Calibri'
type PH = { name: string; prompt?: string; type: 'title' | 'body' | 'pic'; x: number; y: number; w: number; h: number; size?: number; bold?: boolean; soft?: boolean; bullet?: boolean; valign?: 'top' | 'middle' | 'bottom'; align?: 'left' | 'center' }

const TEMPLATES: { title: string; holders: PH[] }[] = [
  {
    title: 'Title',
    holders: [
      { name: 'title', prompt: 'Presentation title', type: 'title', x: 1.0, y: 2.3, w: 11.3, h: 1.6, size: 48, bold: true, valign: 'bottom' },
      { name: 'subtitle', prompt: 'A one-line subtitle for the presentation.', type: 'body', x: 1.0, y: 4.1, w: 11.3, h: 1.0, size: 24, soft: true, valign: 'top' }
    ]
  },
  {
    title: 'Title + body',
    holders: [
      { name: 'title', prompt: 'Slide title', type: 'title', x: 0.9, y: 0.6, w: 11.5, h: 1.0, size: 32, bold: true, valign: 'middle' },
      { name: 'body', prompt: 'Add your text here.', type: 'body', x: 0.9, y: 1.9, w: 11.5, h: 4.8, size: 20, valign: 'top' }
    ]
  },
  {
    title: 'Bullets',
    holders: [
      { name: 'title', prompt: 'Slide title', type: 'title', x: 0.9, y: 0.6, w: 11.5, h: 1.0, size: 32, bold: true, valign: 'middle' },
      { name: 'body', prompt: 'First point', type: 'body', x: 0.9, y: 1.9, w: 11.5, h: 4.8, size: 22, bullet: true, valign: 'top' }
    ]
  },
  {
    title: 'Two columns',
    holders: [
      { name: 'title', prompt: 'Slide title', type: 'title', x: 0.9, y: 0.6, w: 11.5, h: 1.0, size: 32, bold: true, valign: 'middle' },
      { name: 'left', prompt: 'Left column', type: 'body', x: 0.9, y: 1.9, w: 5.6, h: 4.8, size: 20, valign: 'top' },
      { name: 'right', prompt: 'Right column', type: 'body', x: 6.8, y: 1.9, w: 5.6, h: 4.8, size: 20, valign: 'top' }
    ]
  },
  {
    title: 'Section',
    holders: [
      { name: 'title', prompt: 'Section title', type: 'title', x: 1.0, y: 2.7, w: 11.3, h: 1.5, size: 40, bold: true, valign: 'bottom' },
      { name: 'subtitle', prompt: 'A short line about this section.', type: 'body', x: 1.0, y: 4.4, w: 11.3, h: 0.9, size: 22, soft: true, valign: 'top' }
    ]
  },
  {
    title: 'Image + caption',
    holders: [
      { name: 'title', prompt: 'Slide title', type: 'title', x: 0.9, y: 0.6, w: 11.5, h: 1.0, size: 32, bold: true, valign: 'middle' },
      { name: 'image', type: 'pic', x: 0.9, y: 1.8, w: 11.5, h: 4.3 },
      { name: 'caption', prompt: 'Add a caption.', type: 'body', x: 0.9, y: 6.25, w: 11.5, h: 0.6, size: 16, soft: true, align: 'center', valign: 'top' }
    ]
  },
  { title: 'Blank', holders: [] }
]

/** Defines the plain layouts on a deck being built. */
function definePlainTemplates(pres: PptxGenJS): void {
  for (const tpl of TEMPLATES) {
    pres.defineSlideMaster({
      title: tpl.title,
      background: { color: 'FFFFFF' },
      objects: tpl.holders.map((h) => ({
        placeholder: {
          options: {
            name: h.name, type: h.type, x: h.x, y: h.y, w: h.w, h: h.h,
            ...(h.type === 'pic' ? {} : { fontFace: FONT, fontSize: h.size, bold: !!h.bold, color: h.soft ? SOFT : INK, valign: h.valign ?? 'top', align: h.align ?? 'left', margin: 0, ...(h.bullet ? { bullet: true } : {}) })
          },
          text: h.prompt ?? ''
        }
      })) as never
    })
  }
}

/** A deck of one slide on the plain "Title" layout, with a title and subtitle to type over, for the user's "new presentation". */
export async function buildBlankDeck(outputType: 'nodebuffer' | 'arraybuffer' = 'nodebuffer'): Promise<Buffer> {
  const pres = new PptxGenJS()
  pres.layout = 'LAYOUT_WIDE'
  pres.theme = { headFontFace: FONT, bodyFontFace: FONT }
  definePlainTemplates(pres)
  const s = pres.addSlide({ masterName: 'Title' })
  s.addText('Presentation title', { placeholder: 'title' })
  s.addText('A one-line subtitle for the presentation.', { placeholder: 'subtitle' })
  return tidy((await pres.write({ outputType: 'uint8array' })) as Uint8Array, outputType)
}

const W = 13.333
const H = 7.5
const MX = 0.75
const CW = W - MX * 2

/** Font size that keeps a list readable: fewer, shorter lines get larger text. */
export function fitSize(lines: string[], base = 22, min = 14, boxH = 4.6): number {
  const chars = lines.reduce((n, l) => n + Math.max(1, Math.ceil(l.trim().length / 70)), 0) // wrapped lines at ~70 chars
  let size = base
  while (size > min && chars * (size / 72) * 1.55 > boxH) size -= 1
  return size
}

const items = (lines: string[], t: Theme, size: number) =>
  lines.map((l) => {
    const sub = /^\s{2,}/.test(l)
    return { text: l.trim(), options: { bullet: sub ? { indent: 18 } : { indent: 18 }, indentLevel: sub ? 1 : 0, fontSize: sub ? size - 4 : size, color: sub ? t.muted : t.text, breakLine: true, paraSpaceAfter: 8 } }
  })

const colors = (t: Theme) => [t.accent, t.accent2, t.muted, '8E6CEF', 'E4572E', 'F2B134']

/** A deck from slide specs. Layout, colour and type come from the theme, so the model supplies content only. */
export async function buildDeck(opts: { title?: string; theme?: string; slides: SlideSpec[] }, outputType: 'nodebuffer' | 'arraybuffer' = 'nodebuffer'): Promise<Buffer> {
  const t = THEMES[opts.theme ?? 'clean'] ?? THEMES.clean
  const pres = new PptxGenJS()
  pres.layout = 'LAYOUT_WIDE'
  pres.title = opts.title ?? opts.slides[0]?.title ?? 'Presentation'
  pres.theme = { headFontFace: t.heading, bodyFontFace: t.body }
  definePlainTemplates(pres)
  pres.defineSlideMaster({
    title: 'CONTENT',
    background: { color: t.bg },
    slideNumber: { x: W - MX - 0.6, y: H - 0.55, w: 0.6, h: 0.3, fontFace: t.body, fontSize: 10, color: t.muted, align: 'right' }
  })
  pres.defineSlideMaster({ title: 'COVER', background: { color: t.dark ? t.bg : t.panel } })

  const heading = (s: PptxGenJS.Slide, title: string | undefined, sub?: string) => {
    s.addShape('rect', { x: MX, y: 0.62, w: 0.09, h: sub ? 0.95 : 0.6, fill: { color: t.accent }, line: { color: t.accent, width: 0 } })
    s.addText(title ?? '', { x: MX + 0.25, y: 0.5, w: CW - 0.25, h: 0.85, fontFace: t.heading, fontSize: (title ?? '').length > 60 ? 24 : 30, bold: true, color: t.text, valign: 'middle', fit: 'shrink' })
    if (sub) s.addText(sub, { x: MX + 0.25, y: 1.2, w: CW - 0.25, h: 0.4, fontFace: t.body, fontSize: 18, color: t.muted, valign: 'top' })
  }
  const top = (sub?: string) => (sub ? 1.95 : 1.65)

  for (const sp of opts.slides) {
    const cover = sp.layout === 'title' || sp.layout === 'closing' || sp.layout === 'section'
    const s = pres.addSlide({ masterName: cover ? 'COVER' : 'CONTENT' })
    if (sp.notes) s.addNotes(sp.notes)
    if (sp.layout === 'title' || sp.layout === 'closing') {
      s.addShape('rect', { x: 0, y: 0, w: 0.35, h: H, fill: { color: t.accent }, line: { color: t.accent, width: 0 } })
      s.addText(sp.title ?? '', { x: 1.1, y: 2.2, w: W - 2.2, h: 1.8, fontFace: t.heading, fontSize: (sp.title ?? '').length > 40 ? 38 : 48, bold: true, color: t.text, valign: 'bottom', fit: 'shrink' })
      if (sp.subtitle) s.addText(sp.subtitle, { x: 1.1, y: 4.2, w: W - 2.2, h: 1.2, fontFace: t.body, fontSize: 24, color: t.muted, valign: 'top' })
    } else if (sp.layout === 'section') {
      s.addText(sp.title ?? '', { x: 1.1, y: 2.6, w: W - 2.2, h: 1.4, fontFace: t.heading, fontSize: 40, bold: true, color: t.accent, valign: 'middle', fit: 'shrink' })
      s.addShape('rect', { x: 1.1, y: 4.1, w: 1.2, h: 0.06, fill: { color: t.accent2 }, line: { color: t.accent2, width: 0 } })
      if (sp.subtitle) s.addText(sp.subtitle, { x: 1.1, y: 4.35, w: W - 2.2, h: 0.9, fontFace: t.body, fontSize: 22, color: t.muted, valign: 'top' })
    } else if (sp.layout === 'bullets') {
      heading(s, sp.title, sp.subtitle)
      const lines = sp.bullets ?? []
      const y = top(sp.subtitle)
      s.addText(items(lines, t, fitSize(lines, 30, 16, H - y - 0.9)), { x: MX + 0.25, y, w: CW - 0.25, h: H - y - 0.9, fontFace: t.body, valign: 'top', fit: 'shrink' })
    } else if (sp.layout === 'two_column') {
      heading(s, sp.title, sp.subtitle)
      const y = top(sp.subtitle)
      const colW = (CW - 0.5) / 2
      ;([[sp.leftTitle, sp.left ?? [], MX], [sp.rightTitle, sp.right ?? [], MX + colW + 0.5]] as const).forEach(([ct, lines, x]) => {
        s.addShape('roundRect', { x, y, w: colW, h: H - y - 0.9, fill: { color: t.panel }, line: { color: t.panel, width: 0 }, rectRadius: 0.08 })
        let cy = y + 0.2
        if (ct) {
          s.addText(ct, { x: x + 0.25, y: cy, w: colW - 0.5, h: 0.5, fontFace: t.heading, fontSize: 22, bold: true, color: t.accent, valign: 'middle' })
          cy += 0.6
        }
        s.addText(items(lines, t, fitSize(lines, 24, 15, H - cy - 1.1)), { x: x + 0.25, y: cy, w: colW - 0.5, h: H - cy - 1.1, fontFace: t.body, valign: 'top', fit: 'shrink' })
      })
    } else if (sp.layout === 'table') {
      heading(s, sp.title, sp.subtitle)
      const rows = sp.rows ?? []
      const y = top(sp.subtitle)
      const fs = rows.length > 10 ? 13 : rows.length > 6 ? 16 : 20
      const num = (c: string) => /^[-+]?[\d.,%$€£]+[kKmMbB]?$/.test(c.trim())
      s.addTable(
        rows.map((r, ri) => r.map((c) => ({ text: c, options: { bold: ri === 0, color: ri === 0 ? (t.dark ? t.bg : 'FFFFFF') : t.text, fill: { color: ri === 0 ? t.accent : ri % 2 ? t.bg : t.panel }, align: ri > 0 && num(c) ? ('right' as const) : ('left' as const), fontFace: t.body, fontSize: fs, valign: 'middle' as const, margin: [0.06, 0.12, 0.06, 0.12] as [number, number, number, number] } }))),
        { x: MX, y, w: CW, border: { type: 'solid', pt: 0.5, color: t.dark ? '2C3A50' : 'DDE2EA' }, rowH: Math.min(0.8, (H - y - 1) / Math.max(rows.length, 1)) }
      )
    } else if (sp.layout === 'chart' && sp.chart) {
      heading(s, sp.title, sp.subtitle)
      const y = top(sp.subtitle)
      const c = sp.chart
      const side = sp.bullets?.length ? sp.bullets : null
      const chartW = side ? CW * 0.62 : CW
      if (side) {
        const x = MX + chartW + 0.3
        const w = CW - chartW - 0.3
        s.addShape('roundRect', { x, y, w, h: H - y - 0.9, fill: { color: t.panel }, line: { color: t.panel, width: 0 }, rectRadius: 0.08 })
        s.addText(items(side, t, fitSize(side, 20, 14, H - y - 1.3)), { x: x + 0.2, y: y + 0.15, w: w - 0.4, h: H - y - 1.2, fontFace: t.body, valign: 'top', fit: 'shrink' })
      }
      const data = c.series.map((se) => ({ name: se.name, labels: c.labels, values: se.values }))
      const pie = c.type === 'pie' || c.type === 'doughnut'
      const type = c.type === 'bar' || c.type === 'column' ? (pres as any).charts.BAR : c.type === 'line' ? (pres as any).charts.LINE : c.type === 'pie' ? (pres as any).charts.PIE : (pres as any).charts.DOUGHNUT
      s.addChart(type, data, {
        x: MX, y, w: chartW, h: H - y - 0.9,
        chartColors: pie ? colors(t).slice(0, Math.max(c.labels.length, 1)).concat(colors(t)) : colors(t),
        barDir: c.type === 'bar' ? 'bar' : 'col', barGapWidthPct: 60,
        showLegend: pie || c.series.length > 1, legendPos: 'b', legendFontSize: 12, legendColor: t.muted,
        catAxisLabelColor: t.muted, valAxisLabelColor: t.muted, catAxisLabelFontSize: 12, valAxisLabelFontSize: 11,
        valGridLine: { color: t.dark ? '2C3A50' : 'E3E7EE', size: 0.5 }, catGridLine: { style: 'none' },
        showValue: pie || (c.labels.length <= 8 && c.series.length === 1), dataLabelColor: pie ? 'FFFFFF' : t.text, dataLabelFontSize: 12, dataLabelPosition: pie ? undefined : 'outEnd',
        lineSize: 3, lineDataSymbolSize: 8
      } as any)
    } else if (sp.layout === 'image' && sp.image) {
      heading(s, sp.title, sp.subtitle)
      const y = top(sp.subtitle)
      const h = H - y - (sp.caption ? 1.4 : 0.9)
      s.addImage({ data: `${sp.image.mime};base64,${sp.image.data.toString('base64')}`, x: MX, y, w: CW, h, sizing: { type: 'contain', w: CW, h } })
      if (sp.caption) s.addText(sp.caption, { x: MX, y: y + h + 0.1, w: CW, h: 0.4, fontFace: t.body, fontSize: 13, italic: true, color: t.muted, align: 'center' })
    } else if (sp.layout === 'kpi') {
      heading(s, sp.title, sp.subtitle)
      const stats = (sp.stats ?? []).slice(0, 4)
      if (stats.length < 2) throw new Error(`Slide "${sp.title ?? 'kpi'}": the kpi layout needs 2 to 4 stats.`)
      const y = top(sp.subtitle) + 0.3
      const gap = 0.35
      const w = (CW - gap * (stats.length - 1)) / stats.length
      const h = Math.min(3.4, H - y - 1.2)
      stats.forEach((st, i) => {
        const x = MX + i * (w + gap)
        s.addShape('roundRect', { x, y, w, h, fill: { color: t.panel }, line: { color: t.panel, width: 0 }, rectRadius: 0.08 })
        s.addShape('rect', { x: x + 0.3, y: y + 0.3, w: 0.6, h: 0.06, fill: { color: i % 2 ? t.accent2 : t.accent }, line: { color: t.accent, width: 0 } })
        s.addText(st.value, { x: x + 0.2, y: y + 0.5, w: w - 0.4, h: h * 0.5, fontFace: t.heading, fontSize: st.value.length > 8 ? 36 : st.value.length > 5 ? 48 : 60, bold: true, color: t.text, valign: 'middle', fit: 'shrink' })
        s.addText(st.label, { x: x + 0.2, y: y + 0.5 + h * 0.5, w: w - 0.4, h: h * 0.5 - 0.7, fontFace: t.body, fontSize: 18, color: t.muted, valign: 'top', fit: 'shrink' })
      })
      if (sp.caption) s.addText(sp.caption, { x: MX, y: y + h + 0.25, w: CW, h: 0.5, fontFace: t.body, fontSize: 16, color: t.muted })
    } else if (sp.layout === 'quote') {
      s.addText('“', { x: 1.0, y: 1.2, w: 1.5, h: 1.5, fontFace: 'Georgia', fontSize: 120, color: t.accent, valign: 'top' })
      s.addText(sp.quote ?? '', { x: 1.6, y: 2.4, w: W - 3.2, h: 2.6, fontFace: t.heading, fontSize: (sp.quote ?? '').length > 140 ? 26 : 34, color: t.text, valign: 'middle', fit: 'shrink' })
      if (sp.attribution) s.addText('— ' + sp.attribution, { x: 1.6, y: 5.2, w: W - 3.2, h: 0.5, fontFace: t.body, fontSize: 18, color: t.muted })
    } else {
      throw new Error(`Slide "${sp.title ?? sp.layout}": layout ${sp.layout} is missing what it needs (${sp.layout === 'chart' ? 'chart' : sp.layout === 'image' ? 'image' : 'content'}).`)
    }
  }
  return tidy((await pres.write({ outputType: 'uint8array' })) as Uint8Array, outputType)
}

/** The deck with manifest entries for missing parts dropped (see dropDanglingParts). */
export async function tidy(bytes: Uint8Array, outputType: 'nodebuffer' | 'arraybuffer' = 'nodebuffer'): Promise<Buffer> {
  const { zip } = await dropDanglingParts(bytes)
  return (await zip.generateAsync({ type: outputType, compression: 'DEFLATE' })) as unknown as Buffer
}
