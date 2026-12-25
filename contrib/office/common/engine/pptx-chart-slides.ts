import type PptxGenJS from 'pptxgenjs';
import { CW, H, MX, fill } from './pptx-layouts';
import { heading, top } from './pptx-page';
import { fitSize, items, numberFormat } from './pptx-text';
import type { Theme } from './pptx-theme';
import type { Page } from './pptx-page';
import type { SlideSpec } from './pptx';

const CHART_SHAPES: Record<string, string> = { bar: 'BAR', column: 'BAR', line: 'LINE', pie: 'PIE' };

/** The chart with its bars in order of the first series. Lines keep the order given: it is usually time. */
function sorted(chart: NonNullable<SlideSpec['chart']>): NonNullable<SlideSpec['chart']> {
  if (!chart.sort || chart.type === 'line') {
    return chart;
  }

  // A bar chart draws its first label at the bottom, so it takes the opposite order to read the same from the top.
  const up = (chart.sort === 'asc') !== (chart.type === 'bar');
  const order = chart.labels.map((_, i) => i).sort((first, second) => (chart.series[0].values[first] - chart.series[0].values[second]) * (up ? 1 : -1));

  return { ...chart, labels: order.map((i) => chart.labels[i]), series: chart.series.map((se) => ({ ...se, values: order.map((i) => se.values[i]) })) };
}

/** One colour for one series, so colour only means something when it is meant to. */
function chartColors(chart: NonNullable<SlideSpec['chart']>, theme: Theme): string[] {
  if (chart.type === 'pie' || chart.type === 'doughnut') {
    return [...colors(theme), ...colors(theme)];
  }

  if (chart.series.length > 1) {
    return colors(theme);
  }

  if (chart.highlight && chart.type !== 'line') {
    const muted = theme.dark ? '4A5568' : 'C3C9D2';

    return chart.labels.map((label) => (label === chart.highlight ? theme.accent : muted));
  }

  return [theme.accent];
}

const colors = (theme: Theme) => [theme.accent, theme.accent2, theme.muted, '8E6CEF', 'E4572E', 'F2B134'];

function calloutLine({ slide, theme }: Pick<Page, 'slide' | 'theme'>, callout: string, cy: number) {
  slide.addShape('rect', { x: MX, y: cy + 0.05, w: 0.08, h: 0.45, ...fill(theme.accent) });
  slide.addText(callout, {
    x: MX + 0.2,
    y: cy,
    w: CW - 0.2,
    h: 0.55,
    fontFace: theme.body,
    fontSize: 18,
    bold: true,
    color: theme.text,
    valign: 'middle',
    fit: 'shrink'
  });
}

/** The points made about a chart, in a panel beside it. */
function takeaways({ slide, theme }: Pick<Page, 'slide' | 'theme'>, side: string[], plot: { top: number; width: number; height: number }) {
  const { top: bodyTop, width: chartW, height: plotH } = plot;
  const sideLeft = MX + chartW + 0.3;
  const sideWidth = CW - chartW - 0.3;
  const size = fitSize(side, 20, 14, plotH - 0.4);
  // Only as tall as the text, centred on the chart.
  const needed = side.reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 30)), 0) * (size / 72) * 1.5 + side.length * 0.12 + 0.4;
  const sideHeight = Math.min(plotH, needed);
  const py = bodyTop + (plotH - sideHeight) / 2;
  slide.addShape('roundRect', { x: sideLeft, y: py, w: sideWidth, h: sideHeight, ...fill(theme.panel), rectRadius: 0.08 });
  slide.addText(items(side, theme, size), {
    x: sideLeft + 0.2,
    y: py + 0.1,
    w: sideWidth - 0.4,
    h: sideHeight - 0.2,
    fontFace: theme.body,
    valign: 'middle',
    fit: 'shrink'
  });
}

type Chart = NonNullable<SlideSpec['chart']>;

function chartOptions(chart: Chart, theme: Theme) {
  const pie = chart.type === 'pie' || chart.type === 'doughnut';
  const format = numberFormat(
    chart.series.flatMap((se) => se.values),
    chart.prefix,
    chart.suffix
  );

  return {
    chartColors: chartColors(chart, theme),
    barDir: chart.type === 'bar' ? 'bar' : 'col',
    barGapWidthPct: 60,
    showLegend: pie || chart.series.length > 1,
    legendPos: 'b',
    legendFontSize: 12,
    legendColor: theme.muted,
    catAxisLabelColor: theme.muted,
    valAxisLabelColor: theme.muted,
    catAxisLabelFontSize: 12,
    valAxisLabelFontSize: 11,
    valGridLine: { color: theme.dark ? '2C3A50' : 'E3E7EE', size: 0.5 },
    catGridLine: { style: 'none' },
    showValue: pie || (chart.labels.length <= 8 && chart.series.length === 1),
    dataLabelColor: pie ? 'FFFFFF' : theme.text,
    dataLabelFontSize: 12,
    dataLabelPosition: pie ? undefined : 'outEnd',
    dataLabelFormatCode: format,
    valAxisLabelFormatCode: format,
    lineSize: 3,
    lineDataSymbolSize: 8
  };
}

export function chartSlide({ pres, slide, theme, spec: sp }: Page) {
  heading({ slide, theme }, sp.title, sp.subtitle);
  const bodyTop = top(sp.subtitle);
  const chart = sorted(sp.chart!);
  const plotH = H - bodyTop - 0.9 - (sp.callout ? 0.75 : 0);
  if (sp.callout) {
    calloutLine({ slide, theme }, sp.callout, bodyTop + plotH + 0.15);
  }

  const side = sp.bullets?.length ? sp.bullets : null;
  const chartW = side ? CW * 0.62 : CW;
  if (side) {
    takeaways({ slide, theme }, side, { top: bodyTop, width: chartW, height: plotH });
  }

  const chartData = chart.series.map((se) => ({ name: se.name, labels: chart.labels, values: se.values }));
  const type = (pres as unknown as { charts: Record<string, PptxGenJS.CHART_NAME> }).charts[CHART_SHAPES[chart.type] ?? 'DOUGHNUT'];
  slide.addChart(type, chartData, { x: MX, y: bodyTop, w: chartW, h: plotH, ...chartOptions(chart, theme) } as PptxGenJS.IChartOpts);
}
