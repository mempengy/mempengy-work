import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Edge } from '@xyflow/react';
import type { FlowNode } from './model';

type KeyActions = {
  nodes: FlowNode[];
  edges: Edge[];
  undo: () => void;
  redo: () => void;
  clipboard: { copySelection: () => boolean; pasteClipboard: () => void; duplicateSelection: () => void; hasCopied: () => boolean };
  selectAll: () => void;
  removeSelection: () => boolean;
  rename: (nodeId: string) => void;
  openEdge: (edge: Edge) => void;
};

/** A key pressed with Cmd or Ctrl. Returns whether it was used, or null when it is not one of these shortcuts. */
function runModShortcut(key: string, isShifted: boolean, actions: KeyActions): boolean | null {
  const { clipboard } = actions;
  switch (key) {
    case 'z':
      isShifted ? actions.redo() : actions.undo();

      return true;
    case 'y':
      actions.redo();

      return true;
    case 'd':
      clipboard.duplicateSelection();

      return true;
    case 'c':
      return clipboard.copySelection();
    case 'v':
      if (!clipboard.hasCopied()) {
        return false;
      }

      clipboard.pasteClipboard();

      return true;
    case 'a':
      actions.selectAll();

      return true;
    default:
      return null;
  }
}

/** Enter renames the focused or selected node, or opens the selected connection. */
function openSelected(target: HTMLElement, actions: KeyActions) {
  const focused = target.closest<HTMLElement>('.react-flow__node')?.dataset.id;
  const selectedNodes = actions.nodes.filter((node) => node.selected);
  const nodeId = focused ?? (selectedNodes.length === 1 ? selectedNodes[0].id : undefined);
  if (nodeId) {
    actions.rename(nodeId);

    return true;
  }

  const selectedEdges = actions.edges.filter((edge) => edge.selected);
  if (selectedEdges.length !== 1) {
    return false;
  }

  actions.openEdge(selectedEdges[0]);

  return true;
}

function runShortcut(e: ReactKeyboardEvent, actions: KeyActions) {
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  const used = mod ? runModShortcut(key, e.shiftKey, actions) : null;
  if (used !== null) {
    return used;
  }

  if (key === 'delete' || key === 'backspace') {
    return actions.removeSelection();
  }

  return key === 'enter' && !mod && openSelected(e.target as HTMLElement, actions);
}

/** Runs the canvas shortcut for a key, unless it was typed into a field. */
export function handleCanvasKey(e: ReactKeyboardEvent, actions: KeyActions) {
  if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) {
    return;
  }

  if (runShortcut(e, actions)) {
    e.preventDefault();
  }
}
