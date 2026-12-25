import { z } from 'zod';
import type { OfficeFormat } from '../../../../src/shared/ipc';
import { LAYOUTS } from './pptx';
import { ICON_NAMES } from './pptx-icons';

/** What the model gives to make a file. */

/**
 * Excel and PowerPoint files as the agent works on them. Files are made by the generators we already had (they know our
 * slide layouts and themes) and read and changed by Better Office's agent SDK. Every function here takes the file's bytes and gives
 * bytes back: the store, not an open session, is the source of truth, so a call opens the file, does its work and closes it.
 */

const itemSchema = z.object({
  title: z.string(),
  text: z.string().optional(),
  icon: z
    .string()
    .optional()
    .describe(`One of: ${ICON_NAMES.join(', ')}.`)
});

export const brandSchema = z.object({
  accent: z.string().optional().describe('Hex colour like "1F6F50".'),
  accent2: z.string().optional(),
  font: z.string().optional().describe('One font for headings and text. Use one that PowerPoint has.')
});

export const slideSchema = z.object({
  layout: z.enum(LAYOUTS),
  title: z.string().optional(),
  subtitle: z.string().optional(),
  bullets: z
    .array(z.string())
    .max(8)
    .optional()
    .describe('One line each. Start a line with two spaces for a sub-point. On a chart slide, up to 4 short takeaways shown beside the chart.'),
  leftTitle: z.string().optional(),
  left: z.array(z.string()).max(7).optional(),
  rightTitle: z.string().optional(),
  right: z.array(z.string()).max(7).optional(),
  rows: z.array(z.array(z.string())).max(16).optional(),
  chart: z
    .object({
      type: z.enum(['bar', 'column', 'line', 'pie', 'doughnut']),
      labels: z.array(z.string()).min(1).max(24),
      series: z
        .array(z.object({ name: z.string(), values: z.array(z.number()) }))
        .min(1)
        .max(6),
      highlight: z.string().optional().describe('A label to pick out; the rest turn grey.'),
      sort: z.enum(['asc', 'desc']).optional(),
      prefix: z.string().optional().describe('Before each number, like "$".'),
      suffix: z.string().optional().describe('After each number, like "%" or "M".')
    })
    .optional(),
  image: z.string().optional().describe('Path of a png/jpg/gif in the workspace.'),
  stats: z
    .array(z.object({ value: z.string(), label: z.string(), icon: z.string().optional(), delta: z.string().optional().describe('Change, like "+18%".') }))
    .min(2)
    .max(4)
    .optional()
    .describe('For kpi: big numbers like {value:"$4.2M", label:"Q3 revenue, +18% YoY"}.'),
  caption: z.string().optional(),
  quote: z.string().optional(),
  attribution: z.string().optional(),
  items: z
    .array(itemSchema)
    .min(2)
    .max(7)
    .optional()
    .describe(
      'For cards (2-6), process (2-6 steps), timeline (2-6, title = date), funnel (2-6 stages), matrix (exactly 4: top left, top right, bottom left, bottom right), agenda (2-7).'
    ),
  xAxis: z.string().optional(),
  yAxis: z.string().optional(),
  nodes: z
    .array(z.object({ id: z.string(), label: z.string() }))
    .min(2)
    .max(14)
    .optional()
    .describe('For diagram.'),
  edges: z
    .array(z.object({ from: z.string(), to: z.string(), label: z.string().optional() }))
    .max(20)
    .optional(),
  callout: z.string().optional().describe('For chart: the point of the chart in one line.'),
  notes: z.string().optional().describe('Speaker notes for this slide.')
});

export type DeckSlide = z.infer<typeof slideSchema>;

export const sheetSchema = z.object({ name: z.string(), rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))) });

export interface NewOffice {
  format: OfficeFormat;
  title: string;
  theme?: string;
  brand?: z.infer<typeof brandSchema>;
  /** Path of the user's own .pptx or .potx in the workspace, to build on. */
  template?: string;
  slides?: DeckSlide[];
  sheets?: z.infer<typeof sheetSchema>[];
}
