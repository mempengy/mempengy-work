import dagre from '@dagrejs/dagre';
import type PptxGenJS from 'pptxgenjs';
import { iconData } from './pptx-icons';
import { onColor, type Theme } from './pptx-theme';
import type { SlideSpec } from './pptx';

/** The layouts built from boxes: cards, process, timeline, funnel, matrix, agenda, statement, pictures with text, diagrams. */

// oxlint-disable-next-line id-length -- exported slide dimension, imported elsewhere
export const W = 13.333;
// oxlint-disable-next-line id-length -- exported slide dimension, imported elsewhere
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
/** A place on the slide, in inches. */
type Box = { x: number; y: number; w: number; h: number };

const panel = (ctx: Ctx, box: Box) => ctx.s.addShape('roundRect', { ...box, ...fill(ctx.t.panel), rectRadius: 0.08 });

export const icon = async (ctx: Ctx, name: string, { color, left, top, size }: { color: string; left: number; top: number; size: number }) =>
  // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
  void ctx.s.addImage({ data: await iconData(name, color), x: left, y: top, w: size, h: size });

interface Disc {
  x: number;
  y: number;
  diameter: number;
  label: string;
  iconName: string | undefined;
  color: string;
}

/** A numbered or iconed disc. */
async function disc(ctx: Ctx, { x, y, diameter, label, iconName, color }: Disc) {
  ctx.s.addShape('ellipse', { x, y, w: diameter, h: diameter, ...fill(color) });
  if (iconName) {
    await icon(ctx, iconName, { color: onColor(color), left: x + diameter * 0.22, top: y + diameter * 0.22, size: diameter * 0.56 });
  } else {
    ctx.s.addText(label, {
      x,
      y,
      w: diameter,
      h: diameter,
      fontFace: ctx.t.heading,
      fontSize: 18,
      bold: true,
      color: onColor(color),
      align: 'center',
      valign: 'middle',
      margin: 0
    });
  }
}

const text = (ctx: Ctx, value: string, options: PptxGenJS.TextPropsOptions) =>
  void ctx.s.addText(value, { fontFace: ctx.t.body, color: ctx.t.text, valign: 'top', fit: 'shrink', margin: 0, ...options });

export async function cards(ctx: Ctx, items: NonNullable<SlideSpec['items']>) {
  const perRow = items.length <= 4 ? items.length : 3;
  const rows = Math.ceil(items.length / perRow);
  const gap = 0.3;
  const cardWidth = (CW - gap * (perRow - 1)) / perRow;
  const cardHeight = rows === 1 ? Math.min(3.8, BOTTOM - ctx.y) : (BOTTOM - ctx.y - gap) / 2;
  const top = rows === 1 ? ctx.y + Math.max(0, (BOTTOM - ctx.y - cardHeight) / 3) : ctx.y;
  for (const [i, it] of items.entries()) {
    const cardLeft = MX + (i % perRow) * (cardWidth + gap);
    const cardTop = top + Math.floor(i / perRow) * (cardHeight + gap);
    panel(ctx, { x: cardLeft, y: cardTop, w: cardWidth, h: cardHeight });
    let ty = cardTop + 0.3;
    if (it.icon) {
      const color = i % 2 ? ctx.t.accent2 : ctx.t.accent;
      await disc(ctx, { x: cardLeft + 0.3, y: ty, diameter: rows === 1 ? 0.8 : 0.6, label: '', iconName: it.icon, color });
      ty += rows === 1 ? 1.05 : 0.75;
    } else {
      ctx.s.addShape('rect', { x: cardLeft + 0.3, y: ty, w: 0.6, h: 0.06, ...fill(i % 2 ? ctx.t.accent2 : ctx.t.accent) });
      ty += 0.25;
    }

    text(ctx, it.title, { x: cardLeft + 0.3, y: ty, w: cardWidth - 0.6, h: 0.75, fontFace: ctx.t.heading, fontSize: 20, bold: true });
    if (it.text) {
      text(ctx, it.text, {
        x: cardLeft + 0.3,
        y: ty + 0.8,
        w: cardWidth - 0.6,
        h: Math.max(0.4, cardTop + cardHeight - ty - 1),
        fontSize: 16,
        color: ctx.t.muted
      });
    }
  }
}

/** Steps left to right, joined by a line: numbered for a process, dots with the date above for a timeline. */
export async function steps(ctx: Ctx, items: NonNullable<SlideSpec['items']>, timeline: boolean) {
  const columnWidth = CW / items.length;
  const diameter = timeline ? 0.45 : 0.9;
  const lineY = ctx.y + 1.3;
  ctx.s.addShape('rect', { x: MX + columnWidth / 2, y: lineY - 0.02, w: CW - columnWidth, h: 0.04, ...fill(ctx.t.muted) });
  for (const [i, it] of items.entries()) {
    const cx = MX + i * columnWidth + columnWidth / 2;
    const color = i % 2 && timeline ? ctx.t.accent2 : ctx.t.accent;
    if (timeline && !it.icon) {
      ctx.s.addShape('ellipse', { x: cx - diameter / 2, y: lineY - diameter / 2, w: diameter, h: diameter, ...fill(color) });
    } else {
      await disc(ctx, { x: cx - diameter / 2, y: lineY - diameter / 2, diameter, label: String(i + 1), iconName: it.icon, color });
    }

    const box = { x: MX + i * columnWidth + 0.1, w: columnWidth - 0.2, align: 'center' as const };
    if (timeline) {
      text(ctx, it.title, { ...box, y: ctx.y + 0.3, h: 0.55, fontFace: ctx.t.heading, fontSize: 22, bold: true, color: ctx.t.accent, valign: 'bottom' });
    } else {
      text(ctx, it.title, { ...box, y: lineY + 0.7, h: 0.8, fontFace: ctx.t.heading, fontSize: 19, bold: true });
    }

    if (it.text) {
      text(ctx, it.text, { ...box, y: lineY + (timeline ? 0.55 : 1.55), h: BOTTOM - lineY - 1.6, fontSize: 15, color: ctx.t.muted });
    }
  }
}

/** Stages that narrow downwards, with what each means beside it. */
export async function funnel(ctx: Ctx, items: NonNullable<SlideSpec['items']>) {
  const gap = 0.1;
  const bandHeight = Math.min(1.1, (BOTTOM - ctx.y - gap * (items.length - 1)) / items.length);
  const full = CW * 0.55;
  for (const [i, it] of items.entries()) {
    const bandWidth = full * (1 - (i / items.length) * 0.6);
    const left = MX + (full - bandWidth) / 2;
    const top = ctx.y + i * (bandHeight + gap);
    const color = i % 2 ? ctx.t.accent2 : ctx.t.accent;
    ctx.s.addShape('rect', { x: left, y: top, w: bandWidth, h: bandHeight, ...fill(color) });
    text(ctx, it.title, {
      x: left,
      y: top,
      w: bandWidth,
      h: bandHeight,
      fontFace: ctx.t.heading,
      fontSize: 19,
      bold: true,
      color: onColor(color),
      align: 'center',
      valign: 'middle'
    });
    if (it.text) {
      text(ctx, it.text, { x: MX + full + 0.35, y: top, w: CW - full - 0.35, h: bandHeight, fontSize: 16, color: ctx.t.muted, valign: 'middle' });
    }
  }
}

/** Four quadrants, top left first, with a name for each axis. */
export async function matrix(ctx: Ctx, items: NonNullable<SlideSpec['items']>, xAxis?: string, yAxis?: string) {
  const left = MX + 0.6;
  const cellWidth = (MX + CW - left - 0.15) / 2;
  const cellHeight = (BOTTOM - ctx.y - 0.55 - 0.15) / 2;
  for (const [i, it] of items.entries()) {
    const cellLeft = left + (i % 2) * (cellWidth + 0.15);
    const cellTop = ctx.y + Math.floor(i / 2) * (cellHeight + 0.15);
    panel(ctx, { x: cellLeft, y: cellTop, w: cellWidth, h: cellHeight });
    if (it.icon) {
      await icon(ctx, it.icon, { color: ctx.t.accent, left: cellLeft + cellWidth - 0.7, top: cellTop + 0.2, size: 0.45 });
    }

    text(ctx, it.title, { x: cellLeft + 0.25, y: cellTop + 0.2, w: cellWidth - 1.1, h: 0.45, fontFace: ctx.t.heading, fontSize: 20, bold: true });
    if (it.text) {
      text(ctx, it.text, { x: cellLeft + 0.25, y: cellTop + 0.75, w: cellWidth - 0.5, h: cellHeight - 0.9, fontSize: 15, color: ctx.t.muted });
    }
  }

  if (xAxis) {
    text(ctx, `${xAxis} →`, { x: left, y: BOTTOM - 0.4, w: cellWidth * 2 + 0.15, h: 0.35, fontSize: 14, color: ctx.t.muted, align: 'center' });
  }

  if (yAxis) {
    const len = cellHeight * 2 + 0.15;
    text(ctx, `${yAxis} →`, {
      x: MX,
      y: ctx.y,
      w: 0.45,
      h: len,
      vert: 'vert270',
      objectName: 'Axis label',
      fontSize: 14,
      color: ctx.t.muted,
      align: 'center',
      valign: 'middle'
    });
  }
}

export async function agenda(ctx: Ctx, items: NonNullable<SlideSpec['items']>) {
  const rowHeight = Math.min(0.85, (BOTTOM - ctx.y) / items.length);
  for (const [i, it] of items.entries()) {
    const top = ctx.y + i * rowHeight;
    text(ctx, String(i + 1).padStart(2, '0'), {
      x: MX + 0.25,
      y: top,
      w: 0.9,
      h: rowHeight - 0.1,
      fontFace: ctx.t.heading,
      fontSize: 26,
      bold: true,
      color: ctx.t.accent,
      valign: 'middle'
    });
    text(ctx, it.title, { x: MX + 1.35, y: top, w: it.text ? CW * 0.42 : CW - 1.35, h: rowHeight - 0.1, fontSize: 22, valign: 'middle' });
    if (it.text) {
      text(ctx, it.text, { x: MX + 1.5 + CW * 0.42, y: top, w: CW * 0.58 - 1.5, h: rowHeight - 0.1, fontSize: 16, color: ctx.t.muted, valign: 'middle' });
    }

    if (i < items.length - 1) {
      ctx.s.addShape('rect', { x: MX + 0.25, y: top + rowHeight - 0.05, w: CW - 0.25, h: 0.01, ...fill(ctx.t.panel) });
    }
  }
}

/** Boxes and arrows as editable shapes, placed left to right (top to bottom when that fits better). */
export function diagram(ctx: Ctx, nodes: NonNullable<SlideSpec['nodes']>, edges: NonNullable<SlideSpec['edges']>) {
  const ids = new Set(nodes.map((node) => node.id));
  const bad = edges.find((e) => !ids.has(e.from) || !ids.has(e.to));
  if (bad) {
    throw new Error(`Diagram edge ${bad.from} → ${bad.to} names a node that is not in nodes.`);
  }

  const NW = 2.3;
  const NH = 0.9;
  const boxH = BOTTOM - ctx.y;
  const arrange = (rankdir: 'LR' | 'TB') => {
    const graph = new dagre.graphlib.Graph<object, { width: number; height: number; x?: number; y?: number }, object>();
    graph.setGraph({ rankdir, nodesep: 0.4, edgesep: 0.3, ranksep: edges.some((e) => e.label) ? 1.5 : 0.8 });
    graph.setDefaultEdgeLabel(() => ({}));
    for (const node of nodes) {
      graph.setNode(node.id, { width: NW, height: NH });
    }

    for (const e of edges) {
      graph.setEdge(e.from, e.to);
    }

    dagre.layout(graph);
    const size = graph.graph() as { width: number; height: number };

    return { g: graph, size, scale: Math.min(1, CW / size.width, boxH / size.height), rankdir };
  };

  const lr = arrange('LR');
  const tb = arrange('TB');
  const { g, size, scale, rankdir } = lr.scale >= tb.scale ? lr : tb;
  const ox = MX + (CW - size.width * scale) / 2;
  const oy = ctx.y + (boxH - size.height * scale) / 2;
  const at = (id: string) => ({ x: ox + g.node(id).x! * scale, y: oy + g.node(id).y! * scale });
  const nw = NW * scale;
  const nh = NH * scale;

  for (const e of edges) {
    const fromPoint = at(e.from);
    const toPoint = at(e.to);
    const across = rankdir === 'LR';
    const sign = (across ? toPoint.x - fromPoint.x : toPoint.y - fromPoint.y) >= 0 ? 1 : -1;
    const from = across ? { x: fromPoint.x + (sign * nw) / 2, y: fromPoint.y } : { x: fromPoint.x, y: fromPoint.y + (sign * nh) / 2 };
    const to = across ? { x: toPoint.x - (sign * nw) / 2, y: toPoint.y } : { x: toPoint.x, y: toPoint.y - (sign * nh) / 2 };
    ctx.s.addShape('line', {
      x: Math.min(from.x, to.x),
      y: Math.min(from.y, to.y),
      w: Math.abs(to.x - from.x),
      h: Math.abs(to.y - from.y),
      flipH: to.x < from.x,
      flipV: to.y < from.y,
      line: { color: ctx.t.muted, width: 1.5, endArrowType: 'triangle' }
    });
    if (e.label) {
      text(ctx, e.label, { x: (from.x + to.x) / 2 - 0.5, y: (from.y + to.y) / 2 - 0.3, w: 1, h: 0.28, fontSize: 12, color: ctx.t.muted, align: 'center' });
    }
  }

  for (const node of nodes) {
    const position = at(node.id);
    ctx.s.addText(node.label, {
      shape: 'roundRect',
      x: position.x - nw / 2,
      y: position.y - nh / 2,
      w: nw,
      h: nh,
      rectRadius: 0.08,
      ...fill(ctx.t.panel),
      line: { color: ctx.t.accent, width: 1.5 },
      fontFace: ctx.t.body,
      fontSize: Math.max(11, Math.round(18 * scale)),
      color: ctx.t.text,
      align: 'center',
      valign: 'middle',
      fit: 'shrink'
    });
  }
}
