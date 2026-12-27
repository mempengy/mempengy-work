import type { SlideSpec } from './pptx';

type LintSlide = Pick<SlideSpec, 'layout' | 'title' | 'bullets' | 'stats' | 'left' | 'right' | 'rows' | 'chart' | 'notes' | 'quote' | 'items'> & {
  image?: unknown;
};

const wrapped = (text: string, perLine: number) => Math.max(1, Math.ceil(text.trim().length / perLine));

const CONTENT_LAYOUTS = [
  'bullets',
  'two_column',
  'table',
  'chart',
  'image',
  'quote',
  'kpi',
  'cards',
  'process',
  'timeline',
  'funnel',
  'matrix',
  'agenda',
  'image_text',
  'diagram'
];

/** The headline: present, short enough, and not used twice. `seen` holds the titles of the slides before. */
function titleProblems(slide: LintSlide, slideNumber: number, seen: Map<string, number>): string[] {
  const problems: string[] = [];
  const isContent = CONTENT_LAYOUTS.includes(slide.layout);
  if (isContent && slide.layout !== 'quote' && !slide.title) {
    problems.push('content slide without a headline.');
  }

  if (!slide.title) {
    return problems;
  }

  if (isContent && wrapped(slide.title, 45) > 2) {
    problems.push(`title is ${slide.title.length} characters and will wrap to 3 or more lines. Shorten it to one clear sentence.`);
  }

  const dup = seen.get(slide.title.toLowerCase());
  if (dup) {
    problems.push(`same title as slide ${dup}.`);
  } else {
    seen.set(slide.title.toLowerCase(), slideNumber);
  }

  return problems;
}

function listProblems(name: string, lines: string[] | undefined, max: number): string[] {
  if (!lines?.length) {
    return [];
  }

  const problems: string[] = [];
  if (lines.length > max) {
    problems.push(`${lines.length} lines in ${name}; keep it to ${max} or move detail to notes.`);
  }

  const long = lines.filter((line) => line.trim().split(/\s+/).length > 18);
  if (long.length) {
    problems.push(`${long.length} line${long.length > 1 ? 's' : ''} in ${name} over 18 words ("${long[0].trim().slice(0, 40)}…").`);
  }

  const rendered = lines.reduce((total, line) => total + wrapped(line, 70), 0);
  if (rendered > 12) {
    problems.push(`${name} needs about ${rendered} lines of text and the font will shrink below 16pt.`);
  }

  return problems;
}

function tableProblems(rows: LintSlide['rows']): string[] {
  if (!rows) {
    return [];
  }

  const problems: string[] = [];
  if (rows.length > 12) {
    problems.push(`table has ${rows.length} rows; text will be 13pt or smaller. Split it or chart it.`);
  }

  const columnCount = Math.max(...rows.map((row) => row.length));
  if (rows.some((row) => row.length !== columnCount)) {
    problems.push('table rows have different numbers of cells.');
  }

  if (columnCount > 6) {
    problems.push(`table has ${columnCount} columns; more than 6 is hard to read.`);
  }

  return problems;
}

/** Takeaways and numbers that are too long to show at a readable size. */
function numberProblems(slide: LintSlide): string[] {
  const problems: string[] = [];
  if (slide.layout === 'chart' && slide.bullets && slide.bullets.length > 4) {
    problems.push(`${slide.bullets.length} takeaways beside the chart; keep it to 4.`);
  }

  if (slide.stats?.some((stat) => stat.value.length > 10)) {
    problems.push('a stat value over 10 characters will shrink; use a short number like "$4.2M".');
  }

  return problems;
}

function itemProblems(items: LintSlide['items']): string[] {
  const wordy = items?.filter((it) => (it.text?.length ?? 0) > 90 || it.title.length > 34);

  return wordy?.length ? [`${wordy.length} item${wordy.length > 1 ? 's' : ''} too long for a box; keep titles under 5 words and text under 15.`] : [];
}

function pieProblems({ labels, series }: NonNullable<LintSlide['chart']>): string[] {
  const problems: string[] = [];
  if (labels.length > 6) {
    problems.push(`${labels.length} slices in a pie; group the small ones.`);
  }

  if (series.length > 1) {
    problems.push('a pie shows only the first series.');
  }

  return problems;
}

function chartProblems(chart: LintSlide['chart']): string[] {
  if (!chart) {
    return [];
  }

  const problems: string[] = [];
  if (chart.type === 'column' && chart.labels.length > 7) {
    problems.push(`${chart.labels.length} columns; use a bar chart so the labels stay readable.`);
  }

  if (chart.highlight && !chart.labels.includes(chart.highlight)) {
    problems.push(`highlight "${chart.highlight}" is not one of the labels.`);
  }

  if (chart.type === 'pie' || chart.type === 'doughnut') {
    problems.push(...pieProblems(chart));
  }

  if (chart.type === 'line' && chart.labels.length < 3) {
    problems.push(`a line chart with ${chart.labels.length} points; use a column chart.`);
  }

  return problems;
}

function slideProblems(slide: LintSlide, slideNumber: number, seen: Map<string, number>): string[] {
  const at = `Slide ${slideNumber}${slide.title ? ` ("${slide.title.slice(0, 40)}")` : ''}`;

  return [
    ...titleProblems(slide, slideNumber, seen),
    ...listProblems('bullets', slide.bullets, 5),
    ...listProblems('left column', slide.left, 5),
    ...listProblems('right column', slide.right, 5),
    ...numberProblems(slide),
    ...tableProblems(slide.rows),
    ...itemProblems(slide.items),
    ...chartProblems(slide.chart)
  ].map((problem) => `${at}: ${problem}`);
}

/** Problems with the deck as a whole: how it opens, closes and flows. */
function deckProblems(slides: LintSlide[]): string[] {
  const out: string[] = [];
  const first = slides[0];
  if (slides.length > 2 && first && first.layout !== 'title') {
    out.push('Slide 1: a deck of more than 2 slides should open with a title slide.');
  }

  const last = slides[slides.length - 1];
  if (slides.length > 4 && last && last.layout !== 'closing') {
    out.push(`Slide ${slides.length}: end with a closing slide (next steps or thanks).`);
  }

  const bulletRun = slides.findIndex((_, i) => i >= 2 && [0, 1, 2].every((offset) => slides[i - offset].layout === 'bullets'));
  if (bulletRun >= 0) {
    out.push(`Slides ${bulletRun - 1}-${bulletRun + 1}: three bullet slides in a row. Mix in a chart, table, quote or section slide.`);
  }

  if (slides.length > 4 && !slides.some((slide) => slide.notes)) {
    out.push('No speaker notes anywhere; add notes for the detail that does not fit on slides.');
  }

  return out;
}

/** Problems a person would notice when they open the deck. Each warning names the slide, so the model can fix it. */
export function lintDeck(slides: LintSlide[]): string[] {
  const seen = new Map<string, number>();

  return [...slides.flatMap((slide, i) => slideProblems(slide, i + 1, seen)), ...deckProblems(slides)];
}
