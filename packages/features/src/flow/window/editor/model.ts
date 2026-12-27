import { MarkerType, Position, type Edge, type Node } from '@xyflow/react';
import dagre from '@dagrejs/dagre';
import type { FlowData, FlowDirection, FlowEdgeData, FlowNodeKind } from '@mempengy/shared/features/flow/common/flow';

import { copy as flowCopy } from '@mempengy/shared/features/flow/copy';

export const NODE_W = 200;
export const NODE_H = 68;

const TARGET_POSITIONS: Record<FlowDirection, Position> = { LR: Position.Left, RL: Position.Right, BT: Position.Bottom, TB: Position.Top };
const SOURCE_POSITIONS: Record<FlowDirection, Position> = { LR: Position.Right, RL: Position.Left, BT: Position.Top, TB: Position.Bottom };

export const targetPos = (dir: FlowDirection) => TARGET_POSITIONS[dir] ?? Position.Top;
export const sourcePos = (dir: FlowDirection) => SOURCE_POSITIONS[dir] ?? Position.Bottom;

/** Where a new node goes so that the side facing the edge lands on the point where the edge was dropped. */
export function nodeOriginAt(direction: FlowDirection, point: { x: number; y: number }) {
  switch (direction) {
    case 'LR':
      return { x: point.x, y: point.y - NODE_H / 2 };
    case 'RL':
      return { x: point.x - NODE_W, y: point.y - NODE_H / 2 };
    case 'TB':
      return { x: point.x - NODE_W / 2, y: point.y };
    default:
      return { x: point.x - NODE_W / 2, y: point.y - NODE_H };
  }
}

export interface PengyNodeData extends Record<string, unknown> {
  label: string;
  description?: string;
  kind: FlowNodeKind;
  direction: FlowDirection;
}

export type FlowNode = Node<PengyNodeData>;

export const NODE_PALETTE: { kind: FlowNodeKind; label: string }[] = [
  { kind: 'default', label: flowCopy.editor.kind.step },
  { kind: 'input', label: flowCopy.editor.kind.input },
  { kind: 'decision', label: flowCopy.editor.kind.decision },
  { kind: 'output', label: flowCopy.editor.kind.output }
];
export const NODE_DRAG_TYPE = 'application/x-pengy-flow-node';

/** Shared look of every connection: arrow head plus a readable label with a background pill. */
export const EDGE_BASE: Partial<Edge> = {
  markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
  style: { strokeWidth: 1.5 },
  labelStyle: { fontSize: 11, fontWeight: 500, fill: 'var(--color-card-foreground)' },
  labelBgPadding: [6, 3],
  labelBgBorderRadius: 4,
  labelBgStyle: { fill: 'var(--color-card)', stroke: 'var(--color-border)' }
};

export const DIRECTION_NAME: Record<FlowDirection, string> = {
  LR: flowCopy.editor.direction.lr,
  RL: flowCopy.editor.direction.rl,
  TB: flowCopy.editor.direction.tb,
  BT: flowCopy.editor.direction.bt
};

export type Snapshot = { nodes: FlowNode[]; edges: Edge[]; direction: FlowDirection };

export function layoutFlow(flow: FlowData, force = false): { nodes: Node<PengyNodeData>[]; edges: Edge[] } {
  const dir: FlowDirection = flow.direction ?? 'LR';
  const needsLayout = force || flow.nodes.some((node) => node.x === undefined || node.y === undefined);
  const posMap = new Map<string, { x: number; y: number }>();

  if (needsLayout) {
    const graph = new dagre.graphlib.Graph();
    graph.setDefaultEdgeLabel(() => ({}));
    graph.setGraph({ rankdir: dir, nodesep: 48, ranksep: 72, marginx: 24, marginy: 24 });
    for (const node of flow.nodes) {
      graph.setNode(node.id, { width: NODE_W, height: NODE_H });
    }

    for (const e of flow.edges) {
      graph.setEdge(e.source, e.target);
    }

    dagre.layout(graph);
    for (const node of flow.nodes) {
      const position = graph.node(node.id);
      if (position) {
        posMap.set(node.id, { x: Math.round(position.x - NODE_W / 2), y: Math.round(position.y - NODE_H / 2) });
      }
    }
  }

  const nodes: Node<PengyNodeData>[] = flow.nodes.map((node) => {
    const computed = posMap.get(node.id);
    const position = !force && node.x !== undefined && node.y !== undefined ? { x: node.x, y: node.y } : (computed ?? { x: 0, y: 0 });

    return {
      id: node.id,
      type: 'pengy',
      position,
      // oxlint-disable-next-line id-denylist -- React Flow's node field is named data
      data: { label: node.label, description: node.description, kind: node.type ?? 'default', direction: dir }
    };
  });

  const edges: Edge[] = flow.edges.map((e, i) => ({
    ...EDGE_BASE,
    id: e.id ?? `e_${e.source}_${e.target}_${i}`,
    source: e.source,
    target: e.target,
    label: e.label,
    animated: e.animated
  }));

  return { nodes, edges };
}

export const deselect = <Item extends { selected?: boolean }>(items: Item[]): Item[] => items.map((i) => (i.selected ? { ...i, selected: false } : i));

/** The stored form of what the canvas shows. */
export function toFlowData(direction: FlowDirection, nodes: FlowNode[], edges: Edge[]): FlowData {
  return {
    direction,
    nodes: nodes.map((node) => ({
      id: node.id,
      label: node.data.label,
      type: node.data.kind,
      description: node.data.description,
      x: Math.round(node.position.x),
      y: Math.round(node.position.y)
    })),
    edges: edges.map((e): FlowEdgeData => ({
      id: e.id,
      source: e.source,
      target: e.target,
      label: typeof e.label === 'string' ? e.label : undefined,
      animated: e.animated || undefined
    }))
  };
}
