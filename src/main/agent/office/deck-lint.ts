import type { SlideSpec } from './pptx';

type LintSlide = Pick<SlideSpec, 'layout' | 'title' | 'bullets' | 'stats' | 'left' | 'right' | 'rows' | 'chart' | 'notes' | 'quote' | 'items'> & {
  image?: unknown;
};

const wrapped = (s: string, perLine: number) => Math.max(1, Math.ceil(s.trim().length / perLine));

/** Problems a person would notice when they open the deck. Each warning names the slide, so the model can fix it. */
export function lintDeck(slides: LintSlide[]): string[] {
  const out: string[] = [];
  const seen = new Map<string, number>();
  slides.forEach((s, i) => {
    const n = i + 1;
    const at = `Slide ${n}${s.title ? ` ("${s.title.slice(0, 40)}")` : ''}`;
    const content = [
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
    ].includes(s.layout);
    if (content && s.layout !== 'quote' && !s.title) {
      out.push(`${at}: content slide without a headline.`);
    }

    if (s.title) {
      if (content && wrapped(s.title, 45) > 2) {
        out.push(`${at}: title is ${s.title.length} characters and will wrap to 3 or more lines. Shorten it to one clear sentence.`);
      }

      const dup = seen.get(s.title.toLowerCase());
      if (dup) {
        out.push(`${at}: same title as slide ${dup}.`);
      } else {
        seen.set(s.title.toLowerCase(), n);
      }
    }

    const lists: [string, string[] | undefined, number][] = [
      ['bullets', s.bullets, 5],
      ['left column', s.left, 5],
      ['right column', s.right, 5]
    ];
    for (const [name, lines, max] of lists) {
      if (!lines?.length) {
        continue;
      }

      if (lines.length > max) {
        out.push(`${at}: ${lines.length} lines in ${name}; keep it to ${max} or move detail to notes.`);
      }

      const long = lines.filter((l) => l.trim().split(/\s+/).length > 18);
      if (long.length) {
        out.push(`${at}: ${long.length} line${long.length > 1 ? 's' : ''} in ${name} over 18 words ("${long[0].trim().slice(0, 40)}…").`);
      }

      const rendered = lines.reduce((t, l) => t + wrapped(l, 70), 0);
      if (rendered > 12) {
        out.push(`${at}: ${name} needs about ${rendered} lines of text and the font will shrink below 16pt.`);
      }
    }

    if (s.layout === 'chart' && s.bullets && s.bullets.length > 4) {
      out.push(`${at}: ${s.bullets.length} takeaways beside the chart; keep it to 4.`);
    }

    if (s.stats?.some((x) => x.value.length > 10)) {
      out.push(`${at}: a stat value over 10 characters will shrink; use a short number like "$4.2M".`);
    }

    if (s.rows) {
      if (s.rows.length > 12) {
        out.push(`${at}: table has ${s.rows.length} rows; text will be 13pt or smaller. Split it or chart it.`);
      }

      const w = Math.max(...s.rows.map((r) => r.length));
      if (s.rows.some((r) => r.length !== w)) {
        out.push(`${at}: table rows have different numbers of cells.`);
      }

      if (w > 6) {
        out.push(`${at}: table has ${w} columns; more than 6 is hard to read.`);
      }
    }

    const wordy = s.items?.filter((it) => (it.text?.length ?? 0) > 90 || it.title.length > 34);
    if (wordy?.length) {
      out.push(`${at}: ${wordy.length} item${wordy.length > 1 ? 's' : ''} too long for a box; keep titles under 5 words and text under 15.`);
    }

    if (s.chart) {
      if (s.chart.type === 'column' && s.chart.labels.length > 7) {
        out.push(`${at}: ${s.chart.labels.length} columns; use a bar chart so the labels stay readable.`);
      }

      if (s.chart.highlight && !s.chart.labels.includes(s.chart.highlight)) {
        out.push(`${at}: highlight "${s.chart.highlight}" is not one of the labels.`);
      }

      if (s.chart.type === 'pie' || s.chart.type === 'doughnut') {
        if (s.chart.labels.length > 6) {
          out.push(`${at}: ${s.chart.labels.length} slices in a pie; group the small ones.`);
        }

        if (s.chart.series.length > 1) {
          out.push(`${at}: a pie shows only the first series.`);
        }
      }

      if (s.chart.type === 'line' && s.chart.labels.length < 3) {
        out.push(`${at}: a line chart with ${s.chart.labels.length} points; use a column chart.`);
      }
    }
  });
  const first = slides[0];
  if (slides.length > 2 && first && first.layout !== 'title') {
    out.push('Slide 1: a deck of more than 2 slides should open with a title slide.');
  }

  const last = slides[slides.length - 1];
  if (slides.length > 4 && last && last.layout !== 'closing') {
    out.push(`Slide ${slides.length}: end with a closing slide (next steps or thanks).`);
  }

  const bulletRun = slides.findIndex((_, i) => i >= 2 && [0, 1, 2].every((k) => slides[i - k].layout === 'bullets'));
  if (bulletRun >= 0) {
    out.push(`Slides ${bulletRun - 1}-${bulletRun + 1}: three bullet slides in a row. Mix in a chart, table, quote or section slide.`);
  }

  if (slides.length > 4 && !slides.some((s) => s.notes)) {
    out.push('No speaker notes anywhere; add notes for the detail that does not fit on slides.');
  }

  return out;
}
