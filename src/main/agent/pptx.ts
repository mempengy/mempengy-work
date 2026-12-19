import PptxGenJS from 'pptxgenjs'
import JSZip from 'jszip'

export const LAYOUTS = ['title', 'section', 'bullets', 'two_column', 'table', 'chart', 'image', 'quote', 'closing'] as const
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
      const data = c.series.map((se) => ({ name: se.name, labels: c.labels, values: se.values }))
      const pie = c.type === 'pie' || c.type === 'doughnut'
      const type = c.type === 'bar' || c.type === 'column' ? (pres as any).charts.BAR : c.type === 'line' ? (pres as any).charts.LINE : c.type === 'pie' ? (pres as any).charts.PIE : (pres as any).charts.DOUGHNUT
      s.addChart(type, data, {
        x: MX, y, w: CW, h: H - y - 0.9,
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

/**
 * PptxGenJS lists a slide master in [Content_Types].xml that it never writes when a deck has two or more slides.
 * PowerPoint ignores that, but other readers fail on it, so entries for parts that are not in the file are dropped.
 */
export async function tidy(bytes: Uint8Array, outputType: 'nodebuffer' | 'arraybuffer' = 'nodebuffer'): Promise<Buffer> {
  const zip = await JSZip.loadAsync(bytes)
  const f = zip.file('[Content_Types].xml')
  if (f) {
    const xml = await f.async('string')
    const fixed = xml.replace(/<Override\b[^>]*\/>/g, (tag) => {
      const part = /PartName="\/?([^"]+)"/.exec(tag)?.[1]
      return part && !zip.file(part) ? '' : tag
    })
    if (fixed !== xml) zip.file('[Content_Types].xml', fixed)
  }
  return (await zip.generateAsync({ type: outputType, compression: 'DEFLATE' })) as unknown as Buffer
}
