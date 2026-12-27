import { featureCopy } from '../../src/feature-api/shared';

/** The words the flow tools use in the chat: what a call says while it runs, and when it is done. */
export const copy = featureCopy('flow', {
  /** What a node an agent holds while it edits reads as. */
  claims: {
    node: (name: string) => `node ${name}`,
    nodesCount: (count: number) => (count === 1 ? '1 node' : `${count} nodes`)
  },
  flow_create: {
    done: 'Drew flow “{x}”',
    doing: 'Drawing flow “{x}”'
  },
  flow_update: {
    done: 'Updated the flow',
    doing: 'Updating the flow'
  },
  flow_patch: {
    done: 'Edited a flow',
    doing: 'Editing a flow'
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
  downloadJson: 'Download as JSON',
  editor: {
    label: 'Label',
    kind: {
      input: 'Input',
      step: 'Step',
      output: 'Output',
      default: 'Default',
      decision: 'Decision'
    },
    minimap: 'Minimap',
    editNode: 'Edit node',
    addStep: 'Add step',
    optionalHint: 'Optional',
    addNode: 'Add node',
    undo: 'Undo (⌘Z)',
    copyJson: 'Copy JSON',
    editJson: 'Edit JSON',
    description: 'Description',
    json: 'Flow JSON',
    nodeLabel: 'Node label',
    redo: 'Redo (⇧⌘Z)',
    jsonCopied: 'JSON copied',
    autoLayout: 'Auto-layout',
    fit: 'Fit to view',
    showCanvas: 'Show canvas',
    applyChanges: 'Apply changes',
    snap: 'Snap to grid',
    direction: {
      lr: 'left to right',
      rl: 'right to left',
      tb: 'top to bottom',
      bt: 'bottom to top'
    },
    editConnection: 'Edit connection',
    interactive: 'Interactive flow',
    editDetailsTitle: 'Edit node details',
    invalid: 'Invalid flow data',
    animate: ' Animate connection',
    needLabel: 'Enter a node label.',
    deleted: 'This flow was deleted',
    type: 'Type',
    addKind: (kind: string | number | null | undefined) => `Add ${kind}`,
    editDetails: 'Edit details (description, type)',
    needNode: 'A flow must contain at least one node.',
    counts: (nodes: string | number | null | undefined, edges: string | number | null | undefined) => `${nodes} nodes · ${edges} connections`,
    layoutDirection: (direction: string | number | null | undefined) => `Layout direction: ${direction}. Click to switch`,
    addKindTitle: (kind: string | number | null | undefined) => `Add ${kind}: click, or drag onto the canvas (drop on a line to insert)`
  },
  kindNoun: 'Flow'
});
