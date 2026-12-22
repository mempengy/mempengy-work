import type { RefObject } from 'preact';
import { addEdge, reconnectEdge, type Connection, type Edge, type Node, type useReactFlow } from '@xyflow/react';
import type { FlowNodeKind } from '../../../../shared/flow';
import { copy } from '../../../../themes/active';
import { findEdgeAtPoint } from './edge-at-point';
import { EDGE_BASE, NODE_H, NODE_PALETTE, NODE_W, deselect, nodeOriginAt, type FlowNode } from './model';
import type { FlowGraph } from './use-flow-graph';
import type { FlowPanels } from './use-flow-panels';

export const NODE_DRAG_TYPE = 'application/x-pengy-flow-node';

type CreateOptions = { splitEdgeId?: string; from?: { id: string; handle?: string | null } };
type ConnectEndState = { isValid: boolean | null; fromNode: Node | null; fromHandle: { id?: string | null; type: string } | null };
type Context = {
  graph: FlowGraph;
  panels: FlowPanels;
  canvasRef: RefObject<HTMLDivElement | null>;
  screenToFlowPosition: ReturnType<typeof useReactFlow>['screenToFlowPosition'];
};

/** The connections after a node is added: one split in two around it, or a new one leading to it. */
function connectNewNode(edges: Edge[], nodeId: string, options: CreateOptions): Edge[] {
  const nextEdges = deselect(edges);
  const split = options.splitEdgeId ? edges.find((edge) => edge.id === options.splitEdgeId) : undefined;
  if (split) {
    const shared = { ...split, selected: false };

    return [
      ...nextEdges.filter((edge) => edge.id !== split.id),
      { ...shared, id: crypto.randomUUID(), target: nodeId, targetHandle: undefined },
      { ...shared, id: crypto.randomUUID(), source: nodeId, sourceHandle: undefined, label: undefined }
    ];
  }

  if (options.from) {
    return [
      ...nextEdges,
      { ...EDGE_BASE, id: crypto.randomUUID(), source: options.from.id, sourceHandle: options.from.handle ?? undefined, target: nodeId } as Edge
    ];
  }

  return nextEdges;
}

/** Adding nodes to the canvas and connecting them. */
export function createNodeActions({ graph, panels, canvasRef, screenToFlowPosition }: Context) {
  const { nodes, edges } = graph;

  const createNode = (kind: FlowNodeKind, position: { x: number; y: number }, options: CreateOptions = {}) => {
    graph.history.push();
    const nodeId = `node_${crypto.randomUUID()}`;
    const typeLabel = NODE_PALETTE.find((item) => item.kind === kind)?.label ?? copy.editor.flow.kind.step;
    const node: FlowNode = {
      id: nodeId,
      type: 'pengy',
      position,
      selected: true,
      // oxlint-disable-next-line id-denylist -- React Flow's node field is named data
      data: { label: `${typeLabel} ${nodes.length + 1}`, kind, direction: graph.flowRef.current?.direction ?? 'LR' }
    };
    graph.commitGraph([...deselect(nodes), node], connectNewNode(edges, nodeId, options));
    panels.setEditingId(nodeId);
  };

  const centerPosition = (offset = 0) => {
    const bounds = canvasRef.current?.getBoundingClientRect();
    const center = bounds ? screenToFlowPosition({ x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }) : { x: 0, y: 0 };

    return { x: center.x - NODE_W / 2 + offset, y: center.y - NODE_H / 2 + offset };
  };

  const addAtCenter = (kind: FlowNodeKind) => createNode(kind, centerPosition((nodes.length % 6) * 28));

  return { createNode, addAtCenter };
}

/** What the mouse does on the canvas that draws nodes or connections. */
export function createPointerActions(context: Context, createNode: ReturnType<typeof createNodeActions>['createNode']) {
  const { graph, canvasRef, screenToFlowPosition } = context;
  const { nodes, edges } = graph;

  const applyEdges = (next: Edge[]) => {
    graph.setEdges(next);
    graph.scheduleSave(nodes, next);
  };

  const onConnect = (connection: Connection) => {
    graph.history.push();
    applyEdges(addEdge({ ...EDGE_BASE, ...connection, id: crypto.randomUUID() }, edges));
  };

  const onReconnect = (oldEdge: Edge, connection: Connection) => {
    graph.history.push();
    applyEdges(reconnectEdge(oldEdge, connection, edges));
  };

  const onPaletteDragOver = (event: DragEvent) => {
    if (!event.dataTransfer?.types.includes(NODE_DRAG_TYPE)) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const onPaletteDrop = (event: DragEvent) => {
    const kind = event.dataTransfer?.getData(NODE_DRAG_TYPE) as FlowNodeKind | undefined;
    if (!kind || !NODE_PALETTE.some((item) => item.kind === kind)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    const point = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    createNode(kind, { x: point.x - NODE_W / 2, y: point.y - NODE_H / 2 }, { splitEdgeId: findEdgeAtPoint(canvasRef.current, event.clientX, event.clientY) });
  };

  /** Dragging a connection off a node and releasing on empty canvas creates and connects a new node. */
  const onConnectEnd = (event: MouseEvent | TouchEvent, state: ConnectEndState) => {
    if (state.isValid || !state.fromNode || state.fromHandle?.type !== 'source') {
      return;
    }

    const pt = 'changedTouches' in event ? event.changedTouches[0] : event;
    const dropPoint = screenToFlowPosition({ x: pt.clientX, y: pt.clientY });
    const position = nodeOriginAt(graph.flowRef.current?.direction ?? 'LR', dropPoint);
    createNode('default', position, { from: { id: state.fromNode.id, handle: state.fromHandle.id } });
  };

  const onDoubleClick = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).classList.contains('react-flow__pane')) {
      return;
    }

    const position = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    createNode('default', { x: position.x - NODE_W / 2, y: position.y - NODE_H / 2 });
  };

  return { onConnect, onReconnect, onConnectEnd, onPaletteDragOver, onPaletteDrop, onDoubleClick };
}
