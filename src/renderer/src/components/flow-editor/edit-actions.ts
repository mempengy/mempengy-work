import type { RefObject } from 'preact';
import type { Edge } from '@xyflow/react';
import { copy } from '../../../../themes/active';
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
      anchorPopover(window.innerWidth / 2, window.innerHeight / 2);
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
    // oxlint-disable-next-line id-denylist -- React Flow's node field is named data
    const next = nodes.map((node) => (node.id === nodeId ? { ...node, data: { ...node.data, label: text } } : node));
    graph.commitGraph(next, edges);
  };

  return { openDetails, openEdge, renameNode };
}

function createRemoval(graph: FlowGraph, panels: FlowPanels, flash: (message: string) => void) {
  const { nodes, edges } = graph;

  /** Delete the current selection (nodes take their connections with them). Returns false if refused. */
  return (extra?: { nodeId?: string; edgeId?: string }) => {
    const nodeIds = new Set(nodes.filter((node) => node.selected).map((node) => node.id));
    const edgeIds = new Set(edges.filter((e) => e.selected).map((e) => e.id));
    if (extra?.nodeId) {
      nodeIds.add(extra.nodeId);
    }

    if (extra?.edgeId) {
      edgeIds.add(extra.edgeId);
    }

    if (!nodeIds.size && !edgeIds.size) {
      return false;
    }

    if (nodeIds.size >= nodes.length) {
      flash(copy.editor.flow.needNode);
      panels.setEditorError(copy.editor.flow.needNode);

      return false;
    }

    graph.history.push();
    graph.commitGraph(
      nodes.filter((node) => !nodeIds.has(node.id)),
      edges.filter((e) => !edgeIds.has(e.id) && !nodeIds.has(e.source) && !nodeIds.has(e.target))
    );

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
      return panels.setEditorError(copy.editor.flow.needLabel);
    }

    graph.history.push();
    const next = nodes.map((node) =>
      // oxlint-disable-next-line id-denylist -- React Flow's node field is named data
      node.id === nodeDraft.id ? { ...node, data: { ...node.data, label, description: nodeDraft.description.trim() || undefined, kind: nodeDraft.kind } } : node
    );
    graph.commitGraph(next, edges);
    panels.setNodeOpen(false);
    graph.refocusCanvas();
  };

  const saveEdge = () => {
    if (!edgeDraft) {
      return;
    }

    graph.history.push();
    const next = edges.map((edge) => (edge.id === edgeDraft.id ? { ...edge, label: edgeDraft.label.trim() || undefined, animated: edgeDraft.animated } : edge));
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
