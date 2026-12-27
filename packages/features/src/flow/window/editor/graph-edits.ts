/** What an edit makes of the graph. Nothing here changes what it is given, so the canvas can keep the old graph for undo. */
import type { Edge } from '@xyflow/react';
import type { FlowDirection, FlowNodeKind } from '@mempengy/shared/features/flow/common/flow';
import { copy as flowCopy } from '@mempengy/shared/features/flow/copy';
import { EDGE_BASE, NODE_PALETTE, deselect, type FlowNode, type PengyNodeData } from './model';

export interface Graph {
  nodes: FlowNode[];
  edges: Edge[];
}

const PASTE_OFFSET = 32;

export function updateNode(nodes: FlowNode[], nodeId: string, patch: Partial<Pick<PengyNodeData, 'label' | 'description' | 'kind'>>): FlowNode[] {
  // oxlint-disable-next-line id-denylist -- React Flow's node field is named data
  return nodes.map((node) => (node.id === nodeId ? { ...node, data: { ...node.data, ...patch } } : node));
}

export function updateEdge(edges: Edge[], edgeId: string, patch: Pick<Edge, 'label' | 'animated'>): Edge[] {
  return edges.map((edge) => (edge.id === edgeId ? { ...edge, ...patch } : edge));
}

/** What a new node is connected to: it splits a connection in two, or a connection leads to it. */
export interface NewNodeLink {
  splitEdgeId?: string;
  from?: { id: string; handle?: string | null };
}

function connectNewNode(edges: Edge[], nodeId: string, { splitEdgeId, from }: NewNodeLink): Edge[] {
  const nextEdges = deselect(edges);
  const split = splitEdgeId ? edges.find((edge) => edge.id === splitEdgeId) : undefined;
  if (split) {
    const shared = { ...split, selected: false };

    return [
      ...nextEdges.filter((edge) => edge.id !== split.id),
      { ...shared, id: crypto.randomUUID(), target: nodeId, targetHandle: undefined },
      { ...shared, id: crypto.randomUUID(), source: nodeId, sourceHandle: undefined, label: undefined }
    ];
  }

  if (from) {
    return [...nextEdges, { ...EDGE_BASE, id: crypto.randomUUID(), source: from.id, sourceHandle: from.handle ?? undefined, target: nodeId }];
  }

  return nextEdges;
}

export interface NewNode {
  kind: FlowNodeKind;
  position: { x: number; y: number };
  direction: FlowDirection;
}

/** The new node is the only thing selected. */
export function addNode({ nodes, edges }: Graph, { kind, position, direction }: NewNode, link: NewNodeLink = {}): Graph & { nodeId: string } {
  const nodeId = `node_${crypto.randomUUID()}`;
  const typeLabel = NODE_PALETTE.find((item) => item.kind === kind)?.label ?? flowCopy.editor.kind.step;
  const node: FlowNode = {
    id: nodeId,
    type: 'pengy',
    position,
    selected: true,
    // oxlint-disable-next-line id-denylist -- React Flow's node field is named data
    data: { label: `${typeLabel} ${nodes.length + 1}`, kind, direction }
  };

  return { nodeId, nodes: [...deselect(nodes), node], edges: connectNewNode(edges, nodeId, link) };
}

/**
 * Removes the selection and whatever else is named; nodes take their connections with them. Undefined when there is nothing to
 * remove, 'last-node' when no node would be left.
 */
export function removeSelected({ nodes, edges }: Graph, extra: { nodeId?: string; edgeId?: string } = {}): Graph | 'last-node' | undefined {
  const isNodeGone = (node: FlowNode) => !!node.selected || node.id === extra.nodeId;
  const isEdgeGone = (edge: Edge) => !!edge.selected || edge.id === extra.edgeId;
  const goneIds = new Set(nodes.filter(isNodeGone).map((node) => node.id));
  if (!goneIds.size && !edges.some(isEdgeGone)) {
    return undefined;
  }

  if (goneIds.size >= nodes.length) {
    return 'last-node';
  }

  return {
    nodes: nodes.filter((node) => !goneIds.has(node.id)),
    edges: edges.filter((edge) => !isEdgeGone(edge) && !goneIds.has(edge.source) && !goneIds.has(edge.target))
  };
}

/** The selected nodes and the connections between them, or undefined when no node is selected. */
export function copySelected({ nodes, edges }: Graph): Graph | undefined {
  const picked = nodes.filter((node) => node.selected);
  const ids = new Set(picked.map((node) => node.id));

  return picked.length ? { nodes: picked, edges: edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)) } : undefined;
}

/** Adds copies under new ids and selects them. `times`: how often this copy was pasted, this time included; each lands a little further down. */
export function pasteCopied({ nodes, edges }: Graph, copied: Graph, times: number): Graph {
  const offset = times * PASTE_OFFSET;
  const newIds = new Map(copied.nodes.map((node) => [node.id, `node_${crypto.randomUUID()}`]));
  const addedNodes = copied.nodes.map((node) => ({
    ...node,
    id: newIds.get(node.id)!,
    selected: true,
    position: { x: node.position.x + offset, y: node.position.y + offset }
  }));
  const addedEdges = copied.edges.map((edge) => ({
    ...edge,
    id: crypto.randomUUID(),
    source: newIds.get(edge.source)!,
    target: newIds.get(edge.target)!,
    selected: false
  }));

  return { nodes: [...deselect(nodes), ...addedNodes], edges: [...deselect(edges), ...addedEdges] };
}
