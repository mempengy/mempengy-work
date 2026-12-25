import { featureCopy } from '../../src/feature-api/shared';

/** The words of a2ui: what its tools say in the chat, its editor, link card and downloads. */
export const copy = featureCopy('a2ui', {
  a2ui_create: { done: 'Created visual “{x}”', doing: 'Creating visual “{x}”' },
  a2ui_update: { done: 'Updated the visual', doing: 'Updating the visual' },
  a2ui_show: { done: 'Showed a visual', doing: 'Preparing a visual' },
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
  downloadJson: 'Download as JSON',
  visual: {
    json: ' JSON',
    image: 'Image',
    button: 'Button',
    tab: (number: string | number | null | undefined) => `Tab ${number}`,
    actionTriggered: 'Action triggered: ',
    failed: ' Could not render visual block'
  },
  kindNoun: 'Visual',
  kindNounArtifact: 'Visual artifact'
});
