import dagre from '@dagrejs/dagre';
import type PptxGenJS from 'pptxgenjs';
import { iconData } from './pptx-icons';
import { onColor, type Theme } from './pptx-theme';
import type { SlideSpec } from './pptx';

/** The layouts built from boxes: cards, process, timeline, funnel, matrix, agenda, statement, pictures with text, diagrams. */

export const W = 13.333;
export const H = 7.5;
export const MX = 0.75;
export const CW = W - MX * 2;
const BOTTOM = H - 0.8;

export interface Ctx {
  s: PptxGenJS.Slide;
  t: Theme;
  y: number;
}

export const fill = (color: string) => ({ fill: { color }, line: { color, width: 0 } });
const panel = (c: Ctx, x: number, y: number, w: number, h: number) => c.s.addShape('roundRect', { x, y, w, h, ...fill(c.t.panel), rectRadius: 0.08 });

export const icon = async (c: Ctx, name: string, color: string, x: number, y: number, size: number) =>
  void c.s.addImage({ data: await iconData(name, color), x, y, w: size, h: size });

/** A numbered or iconed disc. */
async function disc(c: Ctx, x: number, y: number, d: number, label: string, iconName: string | undefined, color: string) {
  c.s.addShape('ellipse', { x, y, w: d, h: d, ...fill(color) });
  if (iconName) {
    await icon(c, iconName, onColor(color), x + d * 0.22, y + d * 0.22, d * 0.56);
  } else {
    c.s.addText(label, {
      x,
      y,
      w: d,
      h: d,
      fontFace: c.t.heading,
      fontSize: 18,
      bold: true,
      color: onColor(color),
      align: 'center',
      valign: 'middle',
      margin: 0
    });
  }
}

const text = (c: Ctx, value: string, o: PptxGenJS.TextPropsOptions) =>
  void c.s.addText(value, { fontFace: c.t.body, color: c.t.text, valign: 'top', fit: 'shrink', margin: 0, ...o });

export async function cards(c: Ctx, items: NonNullable<SlideSpec['items']>) {
  const perRow = items.length <= 4 ? items.length : 3;
  const rows = Math.ceil(items.length / perRow);
  const gap = 0.3;
  const w = (CW - gap * (perRow - 1)) / perRow;
  const h = rows === 1 ? Math.min(3.8, BOTTOM - c.y) : (BOTTOM - c.y - gap) / 2;
  const top = rows === 1 ? c.y + Math.max(0, (BOTTOM - c.y - h) / 3) : c.y;
  for (const [i, it] of items.entries()) {
    const x = MX + (i % perRow) * (w + gap);
    const y = top + Math.floor(i / perRow) * (h + gap);
    panel(c, x, y, w, h);
    let ty = y + 0.3;
    if (it.icon) {
      await disc(c, x + 0.3, ty, rows === 1 ? 0.8 : 0.6, '', it.icon, i % 2 ? c.t.accent2 : c.t.accent);
      ty += rows === 1 ? 1.05 : 0.75;
    } else {
      c.s.addShape('rect', { x: x + 0.3, y: ty, w: 0.6, h: 0.06, ...fill(i % 2 ? c.t.accent2 : c.t.accent) });
      ty += 0.25;
    }

    text(c, it.title, { x: x + 0.3, y: ty, w: w - 0.6, h: 0.75, fontFace: c.t.heading, fontSize: 20, bold: true });
    if (it.text) {
      text(c, it.text, { x: x + 0.3, y: ty + 0.8, w: w - 0.6, h: Math.max(0.4, y + h - ty - 1), fontSize: 16, color: c.t.muted });
    }
  }
}

/** Steps left to right, joined by a line: numbered for a process, dots with the date above for a timeline. */
export async function steps(c: Ctx, items: NonNullable<SlideSpec['items']>, timeline: boolean) {
  const w = CW / items.length;
  const d = timeline ? 0.45 : 0.9;
  const lineY = c.y + 1.3;
  c.s.addShape('rect', { x: MX + w / 2, y: lineY - 0.02, w: CW - w, h: 0.04, ...fill(c.t.muted) });
  for (const [i, it] of items.entries()) {
    const cx = MX + i * w + w / 2;
    const color = i % 2 && timeline ? c.t.accent2 : c.t.accent;
    if (timeline && !it.icon) {
      c.s.addShape('ellipse', { x: cx - d / 2, y: lineY - d / 2, w: d, h: d, ...fill(color) });
    } else {
      await disc(c, cx - d / 2, lineY - d / 2, d, String(i + 1), it.icon, color);
    }

    const box = { x: MX + i * w + 0.1, w: w - 0.2, align: 'center' as const };
    if (timeline) {
      text(c, it.title, { ...box, y: c.y + 0.3, h: 0.55, fontFace: c.t.heading, fontSize: 22, bold: true, color: c.t.accent, valign: 'bottom' });
    } else {
      text(c, it.title, { ...box, y: lineY + 0.7, h: 0.8, fontFace: c.t.heading, fontSize: 19, bold: true });
    }

    if (it.text) {
      text(c, it.text, { ...box, y: lineY + (timeline ? 0.55 : 1.55), h: BOTTOM - lineY - 1.6, fontSize: 15, color: c.t.muted });
    }
  }
}

/** Stages that narrow downwards, with what each means beside it. */
export async function funnel(c: Ctx, items: NonNullable<SlideSpec['items']>) {
  const gap = 0.1;
  const h = Math.min(1.1, (BOTTOM - c.y - gap * (items.length - 1)) / items.length);
  const full = CW * 0.55;
  for (const [i, it] of items.entries()) {
    const w = full * (1 - (i / items.length) * 0.6);
    const x = MX + (full - w) / 2;
    const y = c.y + i * (h + gap);
    const color = i % 2 ? c.t.accent2 : c.t.accent;
    c.s.addShape('rect', { x, y, w, h, ...fill(color) });
    text(c, it.title, { x, y, w, h, fontFace: c.t.heading, fontSize: 19, bold: true, color: onColor(color), align: 'center', valign: 'middle' });
    if (it.text) {
      text(c, it.text, { x: MX + full + 0.35, y, w: CW - full - 0.35, h, fontSize: 16, color: c.t.muted, valign: 'middle' });
    }
  }
}

/** Four quadrants, top left first, with a name for each axis. */
export async function matrix(c: Ctx, items: NonNullable<SlideSpec['items']>, xAxis?: string, yAxis?: string) {
  const left = MX + 0.6;
  const w = (MX + CW - left - 0.15) / 2;
  const h = (BOTTOM - c.y - 0.55 - 0.15) / 2;
  for (const [i, it] of items.entries()) {
    const x = left + (i % 2) * (w + 0.15);
    const y = c.y + Math.floor(i / 2) * (h + 0.15);
    panel(c, x, y, w, h);
    if (it.icon) {
      await icon(c, it.icon, c.t.accent, x + w - 0.7, y + 0.2, 0.45);
    }

    text(c, it.title, { x: x + 0.25, y: y + 0.2, w: w - 1.1, h: 0.45, fontFace: c.t.heading, fontSize: 20, bold: true });
    if (it.text) {
      text(c, it.text, { x: x + 0.25, y: y + 0.75, w: w - 0.5, h: h - 0.9, fontSize: 15, color: c.t.muted });
    }
  }

  if (xAxis) {
    text(c, `${xAxis} →`, { x: left, y: BOTTOM - 0.4, w: w * 2 + 0.15, h: 0.35, fontSize: 14, color: c.t.muted, align: 'center' });
  }

  if (yAxis) {
    const len = h * 2 + 0.15;
    text(c, `${yAxis} →`, {
      x: MX,
      y: c.y,
      w: 0.45,
      h: len,
      vert: 'vert270',
      objectName: 'Axis label',
      fontSize: 14,
      color: c.t.muted,
      align: 'center',
      valign: 'middle'
    });
  }
}

export async function agenda(c: Ctx, items: NonNullable<SlideSpec['items']>) {
  const h = Math.min(0.85, (BOTTOM - c.y) / items.length);
  for (const [i, it] of items.entries()) {
    const y = c.y + i * h;
    text(c, String(i + 1).padStart(2, '0'), {
      x: MX + 0.25,
      y,
      w: 0.9,
      h: h - 0.1,
      fontFace: c.t.heading,
      fontSize: 26,
      bold: true,
      color: c.t.accent,
      valign: 'middle'
    });
    text(c, it.title, { x: MX + 1.35, y, w: it.text ? CW * 0.42 : CW - 1.35, h: h - 0.1, fontSize: 22, valign: 'middle' });
    if (it.text) {
      text(c, it.text, { x: MX + 1.5 + CW * 0.42, y, w: CW * 0.58 - 1.5, h: h - 0.1, fontSize: 16, color: c.t.muted, valign: 'middle' });
    }

    if (i < items.length - 1) {
      c.s.addShape('rect', { x: MX + 0.25, y: y + h - 0.05, w: CW - 0.25, h: 0.01, ...fill(c.t.panel) });
    }
  }
}

/** Boxes and arrows as editable shapes, placed left to right (top to bottom when that fits better). */
export function diagram(c: Ctx, nodes: NonNullable<SlideSpec['nodes']>, edges: NonNullable<SlideSpec['edges']>) {
  const ids = new Set(nodes.map((n) => n.id));
  const bad = edges.find((e) => !ids.has(e.from) || !ids.has(e.to));
  if (bad) {
    throw new Error(`Diagram edge ${bad.from} → ${bad.to} names a node that is not in nodes.`);
  }

  const NW = 2.3;
  const NH = 0.9;
  const boxH = BOTTOM - c.y;
  const arrange = (rankdir: 'LR' | 'TB') => {
    const g = new dagre.graphlib.Graph<object, { width: number; height: number; x?: number; y?: number }, object>();
    g.setGraph({ rankdir, nodesep: 0.4, edgesep: 0.3, ranksep: edges.some((e) => e.label) ? 1.5 : 0.8 });
    g.setDefaultEdgeLabel(() => ({}));
    for (const n of nodes) {
      g.setNode(n.id, { width: NW, height: NH });
    }

    for (const e of edges) {
      g.setEdge(e.from, e.to);
    }

    dagre.layout(g);
    const size = g.graph() as { width: number; height: number };

    return { g, size, scale: Math.min(1, CW / size.width, boxH / size.height), rankdir };
  };

  const lr = arrange('LR');
  const tb = arrange('TB');
  const { g, size, scale, rankdir } = lr.scale >= tb.scale ? lr : tb;
  const ox = MX + (CW - size.width * scale) / 2;
  const oy = c.y + (boxH - size.height * scale) / 2;
  const at = (id: string) => ({ x: ox + g.node(id).x! * scale, y: oy + g.node(id).y! * scale });
  const nw = NW * scale;
  const nh = NH * scale;

  for (const e of edges) {
    const a = at(e.from);
    const b = at(e.to);
    const across = rankdir === 'LR';
    const sign = (across ? b.x - a.x : b.y - a.y) >= 0 ? 1 : -1;
    const from = across ? { x: a.x + (sign * nw) / 2, y: a.y } : { x: a.x, y: a.y + (sign * nh) / 2 };
    const to = across ? { x: b.x - (sign * nw) / 2, y: b.y } : { x: b.x, y: b.y - (sign * nh) / 2 };
    c.s.addShape('line', {
      x: Math.min(from.x, to.x),
      y: Math.min(from.y, to.y),
      w: Math.abs(to.x - from.x),
      h: Math.abs(to.y - from.y),
      flipH: to.x < from.x,
      flipV: to.y < from.y,
      line: { color: c.t.muted, width: 1.5, endArrowType: 'triangle' }
    });
    if (e.label) {
      text(c, e.label, { x: (from.x + to.x) / 2 - 0.5, y: (from.y + to.y) / 2 - 0.3, w: 1, h: 0.28, fontSize: 12, color: c.t.muted, align: 'center' });
    }
  }

  for (const n of nodes) {
    const p = at(n.id);
    c.s.addText(n.label, {
      shape: 'roundRect',
      x: p.x - nw / 2,
      y: p.y - nh / 2,
      w: nw,
      h: nh,
      rectRadius: 0.08,
      ...fill(c.t.panel),
      line: { color: c.t.accent, width: 1.5 },
      fontFace: c.t.body,
      fontSize: Math.max(11, Math.round(18 * scale)),
      color: c.t.text,
      align: 'center',
      valign: 'middle',
      fit: 'shrink'
    });
  }
}
