import { agenda, cards, diagram, funnel, matrix, steps, type Ctx } from './pptx-layouts';
import { heading, top, type Page } from './pptx-page';
import { chartSlide } from './pptx-chart-slides';
import { quoteSlide, sectionSlide, statementSlide, titleSlide } from './pptx-cover-slides';
import { fullPictureSlide, pictureSlide, pictureWithTextSlide } from './pptx-picture-slides';
import { statsSlide } from './pptx-stat-slides';
import { bulletsSlide, tableSlide, twoColumnSlide } from './pptx-text-slides';
import type { Layout, SlideSpec } from './pptx';

type Renderer = (page: Page) => void | Promise<void>;
type Items = NonNullable<SlideSpec['items']>;

/** A headline over boxes, when the number of items fits the layout. */
const boxed =
  (min: number, max: number, draw: (ctx: Ctx, items: Items, spec: SlideSpec) => Promise<void>): Renderer =>
  async ({ slide, theme, spec }) => {
    heading({ slide, theme }, spec.title, spec.subtitle);
    const boxes = spec.items ?? [];
    if (boxes.length < min || boxes.length > max) {
      throw new Error(`Slide "${spec.title ?? spec.layout}": the ${spec.layout} layout needs ${min === max ? min : `${min} to ${max}`} items.`);
    }

    await draw({ s: slide, t: theme, y: top(spec.subtitle) }, boxes, spec);
  };

function diagramSlide({ slide, theme, spec }: Page) {
  heading({ slide, theme }, spec.title, spec.subtitle);
  diagram({ s: slide, t: theme, y: top(spec.subtitle) }, spec.nodes!, spec.edges ?? []);
}

export const RENDERERS: Record<Layout, Renderer> = {
  title: titleSlide,
  closing: titleSlide,
  section: sectionSlide,
  statement: statementSlide,
  quote: quoteSlide,
  bullets: bulletsSlide,
  two_column: twoColumnSlide,
  table: tableSlide,
  chart: chartSlide,
  kpi: statsSlide,
  image: pictureSlide,
  image_text: pictureWithTextSlide,
  image_full: fullPictureSlide,
  cards: boxed(2, 6, cards),
  process: boxed(2, 6, (ctx, boxes) => steps(ctx, boxes, false)),
  timeline: boxed(2, 6, (ctx, boxes) => steps(ctx, boxes, true)),
  funnel: boxed(2, 6, funnel),
  matrix: boxed(4, 4, (ctx, boxes, spec) => matrix(ctx, boxes, spec.xAxis, spec.yAxis)),
  agenda: boxed(2, 7, agenda),
  diagram: diagramSlide
};

/** The field a layout cannot do without, when the slide has not got it. */
export function missingNeed(spec: SlideSpec): string | null {
  const { layout } = spec;
  if (!(layout in RENDERERS)) {
    return 'content';
  }

  if (layout === 'chart') {
    return spec.chart ? null : 'chart';
  }

  if (layout.startsWith('image')) {
    return spec.image ? null : 'image';
  }

  return layout === 'diagram' && !spec.nodes?.length ? 'nodes' : null;
}
