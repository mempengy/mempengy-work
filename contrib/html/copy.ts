import { featureCopy } from '../../src/feature-api/shared';

/** The words the canvas tools use in the chat: what a call says while it runs, and when it is done. */
export const copy = featureCopy('html', {
  html_create: {
    done: 'Created canvas “{x}”',
    doing: 'Creating canvas “{x}”'
  },
  html_update: {
    done: 'Updated the canvas',
    doing: 'Updating the canvas'
  },
  card: {
    more: (count: string | number | null | undefined) => `+${count} more`,
    flowNumber: (id: string | number | null | undefined) => `Flow #${id}`,
    flowOpen: 'Interactive flow · Click to open',
    flowMissing: (id: string | number | null | undefined) => `Flow artifact #${id} was not found`,
    flowSummary: (nodes: number, edges: number) => `${nodes} node${nodes === 1 ? '' : 's'} · ${edges} edge${edges === 1 ? '' : 's'} · Open flow`,
    uiNumber: (id: string | number | null | undefined) => `UI #${id}`,
    visualMissing: (id: string | number | null | undefined) => `Visual artifact #${id} was not found`,
    visualSummary: (version: string | number | null | undefined) => `Visual artifact · v${version} · Click to open`,
    canvasNumber: (id: string | number | null | undefined) => `Canvas #${id}`,
    canvasMissing: (id: string | number | null | undefined) => `Canvas #${id} was not found`,
    canvasSummary: (version: string | number | null | undefined) => `Canvas · v${version} · Click to open`
  },
  downloadCanvas: 'Download canvas',
  kindNoun: 'Canvas'
});
