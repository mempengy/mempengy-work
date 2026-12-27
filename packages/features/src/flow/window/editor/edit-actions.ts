import type { RefObject } from 'preact';
import type { Edge } from '@xyflow/react';

import { copy as flowCopy } from '@mempengy/shared/features/flow/copy';
import { removeSelected, updateEdge, updateNode } from './graph-edits';
import type { FlowGraph } from './use-flow-graph';
import type { FlowPanels } from './use-flow-panels';

type Context = { graph: FlowGraph; panels: FlowPanels; canvasRef: RefObject<HTMLDivElement | null> };

/** Where a popover opens: the pointer, or under the element when it was opened from the keyboard. */
function createAnchoring({ panels, canvasRef }: Context) {
  const anchorPopover = (clientX: number, clientY: number) => {
    const bounds = canvasRef.current?.getBoundingClientRect();
    panels.setEditorAnchor({ x: clientX - (bounds?.left ?? 0), y: clientY - (bounds?.top ?? 0) });
  };

  const anchorElement = (selector: string) => {
    const rect = canvasRef.current?.querySelector(selector)?.getBoundingClientRect();
    if (rect) {
      anchorPopover(rect.left + rect.width / 2, rect.top + rect.height);
    } else {
      // The middle of the canvas, which in a split pane is not the middle of the window.
      const canvas = canvasRef.current?.getBoundingClientRect();
      anchorPopover(canvas ? canvas.left + canvas.width / 2 : window.innerWidth / 2, canvas ? canvas.top + canvas.height / 2 : window.innerHeight / 2);
    }
  };

  return (selector: string, pointer?: MouseEvent) => {
    if (pointer) {
      anchorPopover(pointer.clientX, pointer.clientY);
    } else {
      anchorElement(selector);
    }
  };
}

/** Opening the node and connection popovers, and renaming a node in place. */
export function createOpenActions(context: Context) {
  const { graph, panels } = context;
  const { nodes, edges } = graph;
  const anchorAt = createAnchoring(context);

  const openDetails = (nodeId: string, pointer?: MouseEvent) => {
    const node = nodes.find((node) => node.id === nodeId);
    if (!node) {
      return;
    }

    panels.setEdgeDraft(null);
    anchorAt(`.react-flow__node[data-id="${nodeId}"]`, pointer);
    panels.setNodeDraft({ id: node.id, label: node.data.label, description: node.data.description ?? '', kind: node.data.kind ?? 'default' });
    panels.setEditorError('');
    panels.setNodeOpen(true);
  };

  const openEdge = (edge: Edge, pointer?: MouseEvent) => {
    panels.setNodeOpen(false);
    anchorAt(`.react-flow__edge[data-id="${edge.id}"] .react-flow__edge-path`, pointer);
    panels.setEdgeDraft({ id: edge.id, label: typeof edge.label === 'string' ? edge.label : '', animated: !!edge.animated });
  };

  const renameNode = (nodeId: string, label: string) => {
    panels.setEditingId(null);
    graph.refocusCanvas();
    const text = label.trim();
    const node = nodes.find((node) => node.id === nodeId);
    if (!text || !node || node.data.label === text) {
      return;
    }

    graph.history.push();
    graph.commitGraph(updateNode(nodes, nodeId, { label: text }), edges);
  };

  return { openDetails, openEdge, renameNode };
}

function createRemoval(graph: FlowGraph, panels: FlowPanels, flash: (message: string) => void) {
  /** Delete the current selection (nodes take their connections with them). Returns false if refused. */
  return (extra?: { nodeId?: string; edgeId?: string }) => {
    const next = removeSelected(graph, extra);
    if (next === 'last-node') {
      flash(flowCopy.editor.needNode);
      panels.setEditorError(flowCopy.editor.needNode);
    }

    if (!next || next === 'last-node') {
      return false;
    }

    graph.history.push();
    graph.commitGraph(next.nodes, next.edges);

    return true;
  };
}

/** Saving what a popover holds, and deleting nodes and connections. */
export function createSaveActions({ graph, panels }: Context, flash: (message: string) => void) {
  const { nodes, edges } = graph;
  const { nodeDraft, edgeDraft } = panels;

  const saveNode = () => {
    const label = nodeDraft.label.trim();
    if (!label) {
      return panels.setEditorError(flowCopy.editor.needLabel);
    }

    graph.history.push();
    graph.commitGraph(updateNode(nodes, nodeDraft.id, { label, description: nodeDraft.description.trim() || undefined, kind: nodeDraft.kind }), edges);
    panels.setNodeOpen(false);
    graph.refocusCanvas();
  };

  const saveEdge = () => {
    if (!edgeDraft) {
      return;
    }

    graph.history.push();
    const next = updateEdge(edges, edgeDraft.id, { label: edgeDraft.label.trim() || undefined, animated: edgeDraft.animated });
    graph.setEdges(next);
    graph.scheduleSave(nodes, next);
    panels.setEdgeDraft(null);
    graph.refocusCanvas();
  };

  const removeSelection = createRemoval(graph, panels, flash);

  const deleteNodeFromPopover = () => {
    if (removeSelection({ nodeId: nodeDraft.id })) {
      panels.setNodeOpen(false);
    }
  };

  const deleteEdgeFromPopover = () => {
    if (!edgeDraft) {
      return;
    }

    if (removeSelection({ edgeId: edgeDraft.id })) {
      panels.setEdgeDraft(null);
    }
  };

  return { saveNode, saveEdge, removeSelection, deleteNodeFromPopover, deleteEdgeFromPopover };
}
