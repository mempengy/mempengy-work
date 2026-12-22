import '@xyflow/react/dist/style.css';
import { ArtifactMeta } from './ArtifactMeta';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  reconnectEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps
} from '@xyflow/react';
import dagre from '@dagrejs/dagre';
import { signal } from '@preact/signals';
import { createContext } from 'preact';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  ArrowRightLeft,
  Code2,
  Copy,
  Eye,
  GitBranch,
  LayoutGrid,
  LogIn,
  LogOut,
  Magnet,
  Map as MapIcon,
  Maximize2,
  Plus,
  Redo2,
  Settings2,
  Trash2,
  Undo2
} from 'lucide-preact';
import { activeId } from '@/state';
import { useArtifactSession } from './use-artifact-session';
import { artifactTick, flowHistoryOpen } from './editor-state';
import { SaveNotice } from './SaveNotice';
import { parseFlow, serializeFlow, type FlowData, type FlowDirection, type FlowEdgeData, type FlowNodeKind } from '../../../shared/flow';
import type { ArtifactVersion } from '../../../shared/ipc';
import { cn } from '@/lib/utils';
import { api } from '@/api';
import { errorMessage } from '../../../shared/errors';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Modal } from './ui/dialog';
import { Tip } from './ui/tooltip';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { useAnimatedPresence } from './ui/motion';
import { copy } from '../../../themes/active';

const NODE_W = 200;
const NODE_H = 68;
const HISTORY_LIMIT = 100;

const targetPos = (dir: FlowDirection) => (dir === 'LR' ? Position.Left : dir === 'RL' ? Position.Right : dir === 'BT' ? Position.Bottom : Position.Top);
const sourcePos = (dir: FlowDirection) => (dir === 'LR' ? Position.Right : dir === 'RL' ? Position.Left : dir === 'BT' ? Position.Top : Position.Bottom);

interface PengyNodeData extends Record<string, unknown> {
  label: string;
  description?: string;
  kind: FlowNodeKind;
  direction: FlowDirection;
}

/** Actions the custom node needs from the canvas (inline rename, details popover). */
const NodeCtx = createContext<{
  editingId: string | null;
  rename: (id: string, label: string) => void;
  stopEdit: () => void;
  openDetails: (id: string, event: MouseEvent) => void;
}>({ editingId: null, rename: () => {}, stopEdit: () => {}, openDetails: () => {} });

const KIND_META: Partial<Record<FlowNodeKind, { label: string; Icon: typeof LogIn }>> = {
  input: { label: copy.editor.flow.kind.input, Icon: LogIn },
  decision: { label: copy.editor.flow.kind.decision, Icon: GitBranch },
  output: { label: copy.editor.flow.kind.output, Icon: LogOut }
};

function PengyNode({ id, data, selected }: NodeProps<Node<PengyNodeData>>) {
  const ctx = useContext(NodeCtx);
  const kind = data.kind ?? 'default';
  const dir = data.direction ?? 'LR';
  const editing = ctx.editingId === id;
  const inputRef = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const meta = KIND_META[kind];

  useEffect(() => {
    if (!editing) {
      return;
    }

    done.current = false;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  const commit = () => {
    if (done.current) {
      return;
    }

    done.current = true;
    ctx.rename(id, inputRef.current?.value ?? data.label);
  };

  return (
    <div
      class={cn(
        'group relative min-w-[160px] max-w-[240px] rounded-lg border bg-card px-3.5 py-2.5 text-card-foreground shadow-sm transition-shadow',
        kind === 'input' && 'border-primary/60 bg-primary/5',
        kind === 'output' && 'border-success/60 bg-success/5',
        kind === 'decision' && 'border-warning/70 bg-warning/10',
        selected && 'ring-2 ring-primary/40'
      )}
    >
      <Handle type="target" position={targetPos(dir)} class="!size-2 !border-card !bg-muted-foreground/60" />
      {meta && (
        <div class="mb-0.5 flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          <meta.Icon size={10} aria-hidden="true" />
          {meta.label}
        </div>
      )}
      {editing ? (
        <input
          ref={inputRef}
          class="nodrag nopan nowheel w-full rounded border-0 bg-background px-1 py-0.5 text-xs font-medium outline-none ring-1 ring-primary/60"
          defaultValue={data.label}
          aria-label={copy.editor.flow.nodeLabel}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              done.current = true;
              ctx.stopEdit();
            }
          }}
          onBlur={commit}
        />
      ) : (
        <div class="text-xs font-medium leading-snug">{data.label}</div>
      )}
      {data.description && <div class="mt-0.5 text-[11px] leading-snug text-muted-foreground">{data.description}</div>}
      {selected && !editing && (
        <Tip label={copy.editor.flow.editDetails}>
          <button
            type="button"
            class="nodrag nopan absolute -right-2 -top-2 flex size-5 items-center justify-center rounded-full border bg-popover text-muted-foreground shadow-sm hover:text-foreground"
            aria-label={copy.editor.flow.editDetailsTitle}
            onClick={(e) => {
              e.stopPropagation();
              ctx.openDetails(id, e as unknown as MouseEvent);
            }}
          >
            <Settings2 size={11} />
          </button>
        </Tip>
      )}
      <Handle type="source" position={sourcePos(dir)} class="!size-2 !border-card !bg-muted-foreground/60" />
    </div>
  );
}

const nodeTypes = { pengy: PengyNode };
const NODE_PALETTE: { kind: FlowNodeKind; label: string }[] = [
  { kind: 'default', label: copy.editor.flow.kind.step },
  { kind: 'input', label: copy.editor.flow.kind.input },
  { kind: 'decision', label: copy.editor.flow.kind.decision },
  { kind: 'output', label: copy.editor.flow.kind.output }
];
const NODE_DRAG_TYPE = 'application/x-pengy-flow-node';
const SNAP_GRID: [number, number] = [10, 10];
const PRO_OPTIONS = { hideAttribution: true };
const MINIMAP_STYLE = { width: 120, height: 80 };

const ago = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Shared look of every connection: arrow head plus a readable label with a background pill. */
const EDGE_BASE: Partial<Edge> = {
  markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
  style: { strokeWidth: 1.5 },
  labelStyle: { fontSize: 11, fontWeight: 500, fill: 'var(--color-card-foreground)' },
  labelBgPadding: [6, 3],
  labelBgBorderRadius: 4,
  labelBgStyle: { fill: 'var(--color-card)', stroke: 'var(--color-border)' }
};

const DIRECTION_NAME: Record<FlowDirection, string> = {
  LR: copy.editor.flow.direction.lr,
  RL: copy.editor.flow.direction.rl,
  TB: copy.editor.flow.direction.tb,
  BT: copy.editor.flow.direction.bt
};

type Snapshot = { nodes: Node<PengyNodeData>[]; edges: Edge[]; direction: FlowDirection };

function layoutFlow(data: FlowData, force = false): { nodes: Node<PengyNodeData>[]; edges: Edge[] } {
  const dir: FlowDirection = data.direction ?? 'LR';
  const needsLayout = force || data.nodes.some((n) => n.x === undefined || n.y === undefined);
  const posMap = new Map<string, { x: number; y: number }>();

  if (needsLayout) {
    const g = new dagre.graphlib.Graph();
    g.setDefaultEdgeLabel(() => ({}));
    g.setGraph({ rankdir: dir, nodesep: 48, ranksep: 72, marginx: 24, marginy: 24 });
    for (const n of data.nodes) {
      g.setNode(n.id, { width: NODE_W, height: NODE_H });
    }

    for (const e of data.edges) {
      g.setEdge(e.source, e.target);
    }

    dagre.layout(g);
    for (const n of data.nodes) {
      const p = g.node(n.id);
      if (p) {
        posMap.set(n.id, { x: Math.round(p.x - NODE_W / 2), y: Math.round(p.y - NODE_H / 2) });
      }
    }
  }

  const nodes: Node<PengyNodeData>[] = data.nodes.map((n) => {
    const computed = posMap.get(n.id);
    const position = !force && n.x !== undefined && n.y !== undefined ? { x: n.x, y: n.y } : (computed ?? { x: 0, y: 0 });

    return {
      id: n.id,
      type: 'pengy',
      position,
      data: { label: n.label, description: n.description, kind: n.type ?? 'default', direction: dir }
    };
  });

  const edges: Edge[] = data.edges.map((e, i) => ({
    ...EDGE_BASE,
    id: e.id ?? `e_${e.source}_${e.target}_${i}`,
    source: e.source,
    target: e.target,
    label: e.label,
    animated: e.animated
  }));

  return { nodes, edges };
}

const deselect = <T extends { selected?: boolean }>(items: T[]): T[] => items.map((i) => (i.selected ? { ...i, selected: false } : i));

function ToolButton({
  title,
  onClick,
  disabled,
  active,
  children
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  children: preact.ComponentChildren;
}) {
  return (
    <Tip label={title}>
      <button
        type="button"
        aria-label={title}
        aria-pressed={active === undefined ? undefined : active}
        disabled={disabled}
        onClick={onClick}
        class={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40',
          active && 'bg-accent text-foreground'
        )}
      >
        {children}
      </button>
    </Tip>
  );
}

function FlowCanvas({ dark, docId }: { dark: boolean; docId: number }) {
  const id = activeId.value;
  const tick = artifactTick.value;
  const { fitView, screenToFlowPosition } = useReactFlow();
  const session = useArtifactSession(id, docId);
  const { artifact = null, draft: raw = '', loaded = !session } = session?.state.value ?? {};
  const has = !!artifact || !loaded;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [showSource, setShowSource] = useState(false);
  const [sourceDraft, setSourceDraft] = useState('');
  const [sourceError, setSourceError] = useState('');
  const [versions, setVersions] = useState<ArtifactVersion[]>([]);
  const [editorError, setEditorError] = useState('');
  const [nodeOpen, setNodeOpen] = useState(false);
  const [nodeDraft, setNodeDraft] = useState<{ id: string; label: string; description: string; kind: FlowNodeKind }>({
    id: '',
    label: '',
    description: '',
    kind: 'default'
  });
  const [editorAnchor, setEditorAnchor] = useState({ x: 0, y: 0 });
  const [edgeDraft, setEdgeDraft] = useState<{ id: string; label: string; animated: boolean } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [snap, setSnap] = useState(false);
  const [showMap, setShowMap] = useState(true);
  const [canvasW, setCanvasW] = useState(800);
  const [hist, setHist] = useState({ undo: 0, redo: 0 });
  const flowRef = useRef<FlowData | null>(null);
  const lastRef = useRef('');
  const noticeTimer = useRef<number | undefined>(undefined);
  const canvasRef = useRef<HTMLDivElement>(null);
  const past = useRef<Snapshot[]>([]);
  const future = useRef<Snapshot[]>([]);
  const userMoved = useRef(false);
  const clip = useRef<{ nodes: Node<PengyNodeData>[]; edges: Edge[] } | null>(null);
  const pasteCount = useRef(0);
  const wantRefocus = useRef(false);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node<PengyNodeData>>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const direction = flowRef.current?.direction ?? 'LR';

  const flash = (message: string) => {
    setNotice(message);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 2500);
  };

  const syncHistory = () => setHist({ undo: past.current.length, redo: future.current.length });
  const snapshot = (): Snapshot => ({ nodes: deselect(nodes), edges: deselect(edges), direction: flowRef.current?.direction ?? 'LR' });
  /** Call right before any user mutation so it can be undone. */
  const pushHistory = () => {
    past.current.push(snapshot());
    if (past.current.length > HISTORY_LIMIT) {
      past.current.shift();
    }

    future.current = [];
    syncHistory();
  };

  const resetHistory = () => {
    past.current = [];
    future.current = [];
    syncHistory();
  };

  const scheduleSave = (nextNodes: Node<PengyNodeData>[], nextEdges: Edge[]) => {
    if (!session || !flowRef.current) {
      return;
    }

    const data: FlowData = {
      direction: flowRef.current.direction ?? 'LR',
      nodes: nextNodes.map((n) => ({
        id: n.id,
        label: n.data.label,
        type: n.data.kind,
        description: n.data.description,
        x: Math.round(n.position.x),
        y: Math.round(n.position.y)
      })),
      edges: nextEdges.map((e): FlowEdgeData => ({
        id: e.id,
        source: e.source,
        target: e.target,
        label: typeof e.label === 'string' ? e.label : undefined,
        animated: e.animated || undefined
      }))
    };
    const json = serializeFlow(data);
    flowRef.current = data;
    lastRef.current = json;
    session.edit(json);
  };

  /** Draws the stored text: the first load, a change by the agent, or an earlier version. */
  const applyText = (text: string) => {
    lastRef.current = text;
    try {
      const parsed = parseFlow(text);
      flowRef.current = parsed;
      const next = layoutFlow(parsed, false);
      setNodes(next.nodes);
      setEdges(next.edges);
      setError(null);
      setEditingId(null);
      resetHistory();
      userMoved.current = false;
      requestAnimationFrame(() => fitView({ padding: 0.2, duration: 250 }));
    } catch (e) {
      setError(errorMessage(e));
      flowRef.current = null;
      setNodes([]);
      setEdges([]);
    }
  };

  // The text the canvas wrote itself is already drawn.
  useEffect(() => {
    if (artifact) {
      if (raw !== lastRef.current) {
        applyText(raw);
      }

      return;
    }

    flowRef.current = null;
    lastRef.current = '';
    setNodes([]);
    setEdges([]);
  }, [session, artifact, raw]);

  useEffect(() => {
    if (flowHistoryOpen.value && id) {
      void api.artifacts.versions(id, docId).then(setVersions);
    }
  }, [flowHistoryOpen.value, id, docId, tick]);

  const closeEditors = () => {
    setNodeOpen(false);
    setEdgeDraft(null);
  };

  useEffect(() => {
    if (!nodeOpen && !edgeDraft) {
      return;
    }

    const dismiss = () => closeEditors();
    window.addEventListener('blur', dismiss);
    document.addEventListener('scroll', dismiss, true);

    return () => {
      window.removeEventListener('blur', dismiss);
      document.removeEventListener('scroll', dismiss, true);
    };
  }, [nodeOpen, edgeDraft]);

  // Keep the diagram framed when the pane is resized, unless the user has panned or zoomed.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) {
      return;
    }

    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      setCanvasW(el.clientWidth);
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!userMoved.current && flowRef.current) {
          void fitView({ padding: 0.2, duration: 150 });
        }
      }, 150);
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, []);

  useEffect(
    () => () => {
      clearTimeout(noticeTimer.current);
    },
    []
  );

  const refocusCanvas = () => canvasRef.current?.focus({ preventScroll: true });

  useEffect(() => {
    if (!wantRefocus.current) {
      return;
    }

    wantRefocus.current = false;
    window.setTimeout(() => {
      const active = document.activeElement;
      if (!active || active === document.body) {
        refocusCanvas();
      }
    }, 60);
  }, [nodes, edges]);

  const commitGraph = (nextNodes: Node<PengyNodeData>[], nextEdges: Edge[]) => {
    setNodes(nextNodes);
    setEdges(nextEdges);
    scheduleSave(nextNodes, nextEdges);
    // Removing the focused node would otherwise drop focus to <body> and break keyboard shortcuts.
    wantRefocus.current = true;
  };

  // ---- undo / redo -------------------------------------------------------
  const restore = (s: Snapshot) => {
    if (flowRef.current) {
      flowRef.current = { ...flowRef.current, direction: s.direction };
    }

    setEditingId(null);
    closeEditors();
    commitGraph(s.nodes, s.edges);
    syncHistory();
  };

  const undo = () => {
    const prev = past.current.pop();
    if (!prev) {
      return;
    }

    future.current.push(snapshot());
    restore(prev);
  };

  const redo = () => {
    const next = future.current.pop();
    if (!next) {
      return;
    }

    past.current.push(snapshot());
    restore(next);
  };

  // ---- connections -------------------------------------------------------
  const onConnect = (connection: Connection) => {
    pushHistory();
    const next = addEdge({ ...EDGE_BASE, ...connection, id: crypto.randomUUID() }, edges);
    setEdges(next);
    scheduleSave(nodes, next);
  };

  const onReconnect = (oldEdge: Edge, connection: Connection) => {
    pushHistory();
    const next = reconnectEdge(oldEdge, connection, edges);
    setEdges(next);
    scheduleSave(nodes, next);
  };

  const anchorPopover = (clientX: number, clientY: number) => {
    const bounds = canvasRef.current?.getBoundingClientRect();
    setEditorAnchor({ x: clientX - (bounds?.left ?? 0), y: clientY - (bounds?.top ?? 0) });
  };

  const anchorElement = (selector: string) => {
    const rect = canvasRef.current?.querySelector(selector)?.getBoundingClientRect();
    if (rect) {
      anchorPopover(rect.left + rect.width / 2, rect.top + rect.height);
    } else {
      anchorPopover(window.innerWidth / 2, window.innerHeight / 2);
    }
  };

  // ---- creating nodes ----------------------------------------------------
  const createNode = (
    kind: FlowNodeKind,
    position: { x: number; y: number },
    opts: { splitEdgeId?: string; from?: { id: string; handle?: string | null } } = {}
  ) => {
    pushHistory();
    const nodeId = `node_${crypto.randomUUID()}`;
    const typeLabel = NODE_PALETTE.find((item) => item.kind === kind)?.label ?? copy.editor.flow.kind.step;
    const node: Node<PengyNodeData> = {
      id: nodeId,
      type: 'pengy',
      position,
      selected: true,
      data: { label: `${typeLabel} ${nodes.length + 1}`, kind, direction: flowRef.current?.direction ?? 'LR' }
    };
    let nextEdges = deselect(edges);
    const split = opts.splitEdgeId ? edges.find((edge) => edge.id === opts.splitEdgeId) : undefined;
    if (split) {
      const shared = { ...split, selected: false };
      nextEdges = [
        ...nextEdges.filter((edge) => edge.id !== split.id),
        { ...shared, id: crypto.randomUUID(), target: nodeId, targetHandle: undefined },
        { ...shared, id: crypto.randomUUID(), source: nodeId, sourceHandle: undefined, label: undefined }
      ];
    } else if (opts.from) {
      nextEdges = [
        ...nextEdges,
        { ...EDGE_BASE, id: crypto.randomUUID(), source: opts.from.id, sourceHandle: opts.from.handle ?? undefined, target: nodeId } as Edge
      ];
    }

    commitGraph([...deselect(nodes), node], nextEdges);
    setEditingId(nodeId);
  };

  const centerPosition = (offset = 0) => {
    const bounds = canvasRef.current?.getBoundingClientRect();
    const center = bounds ? screenToFlowPosition({ x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }) : { x: 0, y: 0 };

    return { x: center.x - NODE_W / 2 + offset, y: center.y - NODE_H / 2 + offset };
  };

  const addAtCenter = (kind: FlowNodeKind) => createNode(kind, centerPosition((nodes.length % 6) * 28));

  const edgeAtPoint = (x: number, y: number) => {
    let closest: { id: string; distance: number } | null = null;
    const paths = canvasRef.current?.querySelectorAll<SVGPathElement>('.react-flow__edge-path') ?? [];
    for (const path of paths) {
      const edgeId = path.closest<SVGGElement>('.react-flow__edge')?.getAttribute('data-id');
      const matrix = path.getScreenCTM();
      if (!edgeId || !matrix) {
        continue;
      }

      const length = path.getTotalLength();
      if (length < 80) {
        continue;
      }

      for (let at = 32; at < length - 32; at += 8) {
        const point = path.getPointAtLength(at);
        const screenX = matrix.a * point.x + matrix.c * point.y + matrix.e;
        const screenY = matrix.b * point.x + matrix.d * point.y + matrix.f;
        const distance = Math.hypot(screenX - x, screenY - y);
        if (distance < 22 && (!closest || distance < closest.distance)) {
          closest = { id: edgeId, distance };
        }
      }
    }

    return closest?.id;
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
    createNode(kind, { x: point.x - NODE_W / 2, y: point.y - NODE_H / 2 }, { splitEdgeId: edgeAtPoint(event.clientX, event.clientY) });
  };

  /** Dragging a connection off a node and releasing on empty canvas creates and connects a new node. */
  const onConnectEnd = (
    event: MouseEvent | TouchEvent,
    state: { isValid: boolean | null; fromNode: Node | null; fromHandle: { id?: string | null; type: string } | null }
  ) => {
    if (state.isValid || !state.fromNode || state.fromHandle?.type !== 'source') {
      return;
    }

    const pt = 'changedTouches' in event ? event.changedTouches[0] : event;
    const p = screenToFlowPosition({ x: pt.clientX, y: pt.clientY });
    const dir = flowRef.current?.direction ?? 'LR';
    const position =
      dir === 'LR'
        ? { x: p.x, y: p.y - NODE_H / 2 }
        : dir === 'RL'
          ? { x: p.x - NODE_W, y: p.y - NODE_H / 2 }
          : dir === 'TB'
            ? { x: p.x - NODE_W / 2, y: p.y }
            : { x: p.x - NODE_W / 2, y: p.y - NODE_H };
    createNode('default', position, { from: { id: state.fromNode.id, handle: state.fromHandle.id } });
  };

  // ---- editing -----------------------------------------------------------
  const openDetails = (nodeId: string, anchor?: MouseEvent) => {
    const node = nodes.find((n) => n.id === nodeId);
    if (!node) {
      return;
    }

    setEdgeDraft(null);
    if (anchor) {
      anchorPopover(anchor.clientX, anchor.clientY);
    } else {
      anchorElement(`.react-flow__node[data-id="${nodeId}"]`);
    }

    setNodeDraft({ id: node.id, label: node.data.label, description: node.data.description ?? '', kind: node.data.kind ?? 'default' });
    setEditorError('');
    setNodeOpen(true);
  };

  const openEdge = (edge: Edge, anchor?: MouseEvent) => {
    setNodeOpen(false);
    if (anchor) {
      anchorPopover(anchor.clientX, anchor.clientY);
    } else {
      anchorElement(`.react-flow__edge[data-id="${edge.id}"] .react-flow__edge-path`);
    }

    setEdgeDraft({ id: edge.id, label: typeof edge.label === 'string' ? edge.label : '', animated: !!edge.animated });
  };

  const renameNode = (nodeId: string, label: string) => {
    setEditingId(null);
    refocusCanvas();
    const text = label.trim();
    const node = nodes.find((n) => n.id === nodeId);
    if (!text || !node || node.data.label === text) {
      return;
    }

    pushHistory();
    const next = nodes.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, label: text } } : n));
    commitGraph(next, edges);
  };

  const saveNode = () => {
    const label = nodeDraft.label.trim();
    if (!label) {
      return setEditorError(copy.editor.flow.needLabel);
    }

    pushHistory();
    const next = nodes.map((node) =>
      node.id === nodeDraft.id ? { ...node, data: { ...node.data, label, description: nodeDraft.description.trim() || undefined, kind: nodeDraft.kind } } : node
    );
    commitGraph(next, edges);
    setNodeOpen(false);
    refocusCanvas();
  };

  const saveEdge = () => {
    if (!edgeDraft) {
      return;
    }

    pushHistory();
    const next = edges.map((edge) => (edge.id === edgeDraft.id ? { ...edge, label: edgeDraft.label.trim() || undefined, animated: edgeDraft.animated } : edge));
    setEdges(next);
    scheduleSave(nodes, next);
    setEdgeDraft(null);
    refocusCanvas();
  };

  /** Delete the current selection (nodes take their connections with them). Returns false if refused. */
  const removeSelection = (extra?: { nodeId?: string; edgeId?: string }) => {
    const nodeIds = new Set(nodes.filter((n) => n.selected).map((n) => n.id));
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
      setEditorError(copy.editor.flow.needNode);

      return false;
    }

    pushHistory();
    commitGraph(
      nodes.filter((n) => !nodeIds.has(n.id)),
      edges.filter((e) => !edgeIds.has(e.id) && !nodeIds.has(e.source) && !nodeIds.has(e.target))
    );

    return true;
  };

  const deleteNodeFromPopover = () => {
    if (removeSelection({ nodeId: nodeDraft.id })) {
      setNodeOpen(false);
    }
  };

  const deleteEdgeFromPopover = () => {
    if (!edgeDraft) {
      return;
    }

    if (removeSelection({ edgeId: edgeDraft.id })) {
      setEdgeDraft(null);
    }
  };

  // ---- clipboard ---------------------------------------------------------
  const copySelection = () => {
    const picked = nodes.filter((n) => n.selected);
    if (!picked.length) {
      return false;
    }

    const ids = new Set(picked.map((n) => n.id));
    clip.current = { nodes: picked, edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)) };
    pasteCount.current = 0;

    return true;
  };

  const pasteClipboard = () => {
    const c = clip.current;
    if (!c) {
      return;
    }

    pushHistory();
    const offset = ++pasteCount.current * 32;
    const idMap = new Map(c.nodes.map((n) => [n.id, `node_${crypto.randomUUID()}`]));
    const added = c.nodes.map((n) => ({ ...n, id: idMap.get(n.id)!, selected: true, position: { x: n.position.x + offset, y: n.position.y + offset } }));
    const addedEdges = c.edges.map((e) => ({ ...e, id: crypto.randomUUID(), source: idMap.get(e.source)!, target: idMap.get(e.target)!, selected: false }));
    commitGraph([...deselect(nodes), ...added], [...deselect(edges), ...addedEdges]);
  };

  const duplicateSelection = () => {
    if (copySelection()) {
      pasteClipboard();
    }
  };

  // ---- layout ------------------------------------------------------------
  const fit = () => {
    userMoved.current = false;
    void fitView({ padding: 0.2, duration: 250 });
  };

  const relayout = (data: FlowData) => {
    pushHistory();
    flowRef.current = data;
    const next = layoutFlow(data, true);
    commitGraph(next.nodes, next.edges);
    userMoved.current = false;
    requestAnimationFrame(() => fitView({ padding: 0.2, duration: 300 }));
  };

  const autoLayout = () => flowRef.current && relayout(flowRef.current);
  const toggleDirection = () => {
    if (!flowRef.current) {
      return;
    }

    relayout({ ...flowRef.current, direction: direction === 'LR' ? 'TB' : 'LR' });
  };

  // ---- JSON source -------------------------------------------------------
  const openSource = () => {
    setSourceDraft(raw);
    setSourceError('');
    setShowSource(true);
  };

  const applySource = () => {
    try {
      const parsed = parseFlow(sourceDraft);
      pushHistory();
      flowRef.current = parsed;
      const next = layoutFlow(parsed, false);
      commitGraph(next.nodes, next.edges);
      setSourceError('');
      setShowSource(false);
      userMoved.current = false;
      requestAnimationFrame(() => fitView({ padding: 0.2, duration: 250 }));
    } catch (e) {
      setSourceError(errorMessage(e));
    }
  };

  const copySource = () => {
    void navigator.clipboard?.writeText(showSource ? sourceDraft : raw).then(() => flash(copy.editor.flow.jsonCopied));
  };

  // ---- keyboard ----------------------------------------------------------
  const onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('input, textarea, select, [contenteditable="true"]')) {
      return;
    }

    if (nodeOpen || edgeDraft || showSource) {
      return;
    }

    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'z') {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    } else if (mod && key === 'y') {
      e.preventDefault();
      redo();
    } else if (mod && key === 'd') {
      e.preventDefault();
      duplicateSelection();
    } else if (mod && key === 'c') {
      if (copySelection()) {
        e.preventDefault();
      }
    } else if (mod && key === 'v') {
      if (clip.current) {
        e.preventDefault();
        pasteClipboard();
      }
    } else if (mod && key === 'a') {
      e.preventDefault();
      setNodes((ns) => ns.map((n) => ({ ...n, selected: true })));
    } else if (key === 'delete' || key === 'backspace') {
      if (removeSelection()) {
        e.preventDefault();
      }
    } else if (key === 'enter' && !mod) {
      const focused = target.closest<HTMLElement>('.react-flow__node')?.dataset.id;
      const selectedNodes = nodes.filter((n) => n.selected);
      const nodeId = focused ?? (selectedNodes.length === 1 ? selectedNodes[0].id : undefined);
      if (nodeId) {
        e.preventDefault();
        setEditingId(nodeId);

        return;
      }

      const selectedEdges = edges.filter((edge) => edge.selected);
      if (selectedEdges.length === 1) {
        e.preventDefault();
        openEdge(selectedEdges[0]);
      }
    }
  };

  const onCanvasDoubleClick = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).classList.contains('react-flow__pane')) {
      return;
    }

    const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    createNode('default', { x: p.x - NODE_W / 2, y: p.y - NODE_H / 2 });
  };

  const submitOnEnter = (action: () => void) => (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !(e.target as HTMLElement).matches('textarea')) {
      e.preventDefault();
      action();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      action();
    }
  };

  const renameRef = useRef(renameNode);
  renameRef.current = renameNode;
  const openDetailsRef = useRef(openDetails);
  openDetailsRef.current = openDetails;
  const stats = nodes.length ? copy.editor.flow.counts(nodes.length, edges.length) : '';
  const status = error ? copy.editor.flow.invalid : notice || stats || copy.editor.flow.interactive;
  const mapVisible = showMap && canvasW >= 480;
  const ctx = useMemo(
    () => ({
      editingId,
      rename: (nodeId: string, label: string) => renameRef.current(nodeId, label),
      stopEdit: () => {
        setEditingId(null);
        refocusCanvas();
      },
      openDetails: (nodeId: string, event: MouseEvent) => openDetailsRef.current(nodeId, event)
    }),
    [editingId]
  );
  const canvasMode = !showSource && !error;
  const historyPresence = useAnimatedPresence(flowHistoryOpen.value);
  const lastEdgeDraft = useRef(edgeDraft);
  if (edgeDraft) {
    lastEdgeDraft.current = edgeDraft;
  }

  const shownEdgeDraft = edgeDraft ?? lastEdgeDraft.current;

  return (
    <div class="relative flex h-full flex-col">
      {!has && (
        <div class="enter-soft absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 px-8 text-center">
          <div class="text-sm font-medium">{copy.editor.flow.deleted}</div>
          <div class="text-xs text-muted-foreground">{copy.common.closeTab}</div>
        </div>
      )}
      <div class="flex shrink-0 items-center gap-1 border-b bg-muted/30 px-3 py-1.5">
        <Tip label={status}>
          <span class={cn('min-w-0 flex-1 truncate text-[11px] text-muted-foreground', error && 'text-destructive')} aria-live="polite">
            {status}
          </span>
        </Tip>
        {canvasMode && (
          <>
            <ToolButton title={copy.editor.flow.undo} onClick={undo} disabled={!has || !hist.undo}>
              <Undo2 size={14} />
            </ToolButton>
            <ToolButton title={copy.editor.flow.redo} onClick={redo} disabled={!has || !hist.redo}>
              <Redo2 size={14} />
            </ToolButton>
            <span class="mx-0.5 h-4 w-px shrink-0 bg-border" />
            <ToolButton title={copy.editor.flow.addStep} onClick={() => addAtCenter('default')} disabled={!has}>
              <Plus size={14} />
            </ToolButton>
            <ToolButton title={copy.editor.flow.autoLayout} onClick={autoLayout} disabled={!has}>
              <LayoutGrid size={14} />
            </ToolButton>
            <ToolButton title={copy.editor.flow.layoutDirection(DIRECTION_NAME[direction])} onClick={toggleDirection} disabled={!has}>
              <ArrowRightLeft size={14} class={direction === 'TB' || direction === 'BT' ? 'rotate-90' : ''} />
            </ToolButton>
            <ToolButton title={copy.editor.flow.snap} onClick={() => setSnap((v) => !v)} active={snap}>
              <Magnet size={14} />
            </ToolButton>
            <ToolButton title={copy.editor.flow.minimap} onClick={() => setShowMap((v) => !v)} active={showMap}>
              <MapIcon size={14} />
            </ToolButton>
            <ToolButton title={copy.editor.flow.fit} onClick={fit}>
              <Maximize2 size={14} />
            </ToolButton>
          </>
        )}
        <ToolButton title={copy.editor.flow.copyJson} onClick={copySource} disabled={!raw}>
          <Copy size={14} />
        </ToolButton>
        <ToolButton
          title={showSource ? copy.editor.flow.showCanvas : copy.editor.flow.editJson}
          onClick={() => (showSource ? setShowSource(false) : openSource())}
          active={showSource}
        >
          {showSource ? <Eye size={14} /> : <Code2 size={14} />}
        </ToolButton>
      </div>
      <SaveNotice session={session} />
      <div
        ref={canvasRef}
        tabIndex={-1}
        class="relative min-h-0 flex-1 outline-none"
        onKeyDown={onKeyDown}
        onDblClick={onCanvasDoubleClick}
        onDragOver={onPaletteDragOver}
        onDrop={onPaletteDrop}
      >
        <Popover open={nodeOpen} onOpenChange={setNodeOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-hidden="true"
              tabIndex={-1}
              class="pointer-events-none absolute z-0 size-px opacity-0"
              style={{ left: editorAnchor.x, top: editorAnchor.y }}
            />
          </PopoverTrigger>
          <PopoverContent align="start" side="bottom" collisionPadding={12} class="w-80 p-4" onInteractOutside={closeEditors}>
            <div class="mb-3 text-sm font-semibold">{copy.editor.flow.editNode}</div>
            <div class="space-y-3" onKeyDown={submitOnEnter(saveNode)}>
              <label class="block space-y-1 text-xs font-medium">
                {copy.editor.flow.label}
                <Input autoFocus value={nodeDraft.label} onInput={(e) => setNodeDraft((draft) => ({ ...draft, label: e.currentTarget.value }))} />
              </label>
              <label class="block space-y-1 text-xs font-medium">
                {copy.editor.flow.description}
                <Textarea rows={3} value={nodeDraft.description} onInput={(e) => setNodeDraft((draft) => ({ ...draft, description: e.currentTarget.value }))} />
              </label>
              <label class="block space-y-1 text-xs font-medium">
                {copy.editor.flow.type}
                <select
                  class="h-9 w-full rounded-md border bg-card px-3 text-[13px]"
                  value={nodeDraft.kind}
                  onChange={(e) => setNodeDraft((draft) => ({ ...draft, kind: e.currentTarget.value as FlowNodeKind }))}
                >
                  <option value="default">{copy.editor.flow.kind.default}</option>
                  <option value="input">{copy.editor.flow.kind.input}</option>
                  <option value="decision">{copy.editor.flow.kind.decision}</option>
                  <option value="output">{copy.editor.flow.kind.output}</option>
                </select>
              </label>
              {editorError && <p class="text-xs text-destructive">{editorError}</p>}
              <div class="flex justify-between gap-2 pt-2">
                <Button variant="danger" onClick={deleteNodeFromPopover}>
                  <Trash2 size={13} />
                  {copy.common.delete}
                </Button>
                <div class="flex gap-2">
                  <Button variant="ghost" onClick={() => setNodeOpen(false)}>
                    {copy.common.cancel}
                  </Button>
                  <Button onClick={saveNode}>{copy.common.save}</Button>
                </div>
              </div>
            </div>
          </PopoverContent>
        </Popover>
        <Popover open={!!edgeDraft} onOpenChange={(open) => !open && setEdgeDraft(null)}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-hidden="true"
              tabIndex={-1}
              class="pointer-events-none absolute z-0 size-px opacity-0"
              style={{ left: editorAnchor.x, top: editorAnchor.y }}
            />
          </PopoverTrigger>
          <PopoverContent align="start" side="bottom" collisionPadding={12} class="w-72 p-4" onInteractOutside={closeEditors}>
            <div class="mb-3 text-sm font-semibold">{copy.editor.flow.editConnection}</div>
            {shownEdgeDraft && (
              <div class="space-y-3" onKeyDown={submitOnEnter(saveEdge)}>
                <label class="block space-y-1 text-xs font-medium">
                  {copy.editor.flow.label}
                  <Input
                    autoFocus
                    value={shownEdgeDraft.label}
                    placeholder={copy.editor.flow.optionalHint}
                    onInput={(e) => setEdgeDraft((draft) => draft && { ...draft, label: e.currentTarget.value })}
                  />
                </label>
                <label class="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={shownEdgeDraft.animated}
                    onChange={(e) => setEdgeDraft((draft) => draft && { ...draft, animated: e.currentTarget.checked })}
                  />
                  {copy.editor.flow.animate}
                </label>
                <div class="flex justify-between gap-2 pt-2">
                  <Button variant="danger" onClick={deleteEdgeFromPopover}>
                    <Trash2 size={13} />
                    {copy.common.delete}
                  </Button>
                  <div class="flex gap-2">
                    <Button variant="ghost" onClick={() => setEdgeDraft(null)}>
                      {copy.common.cancel}
                    </Button>
                    <Button onClick={saveEdge}>{copy.common.save}</Button>
                  </div>
                </div>
              </div>
            )}
          </PopoverContent>
        </Popover>
        {showSource || error ? (
          <div class="flex h-full flex-col gap-2 p-4">
            {error && <div class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</div>}
            {error ? (
              <pre class="scroll-y min-h-0 flex-1 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-[11px] leading-5 select-text">
                <code>{raw}</code>
              </pre>
            ) : (
              <>
                <textarea
                  class="min-h-0 flex-1 resize-none rounded-lg border bg-muted/40 p-3 font-mono text-[11px] leading-5 caret-primary outline-none transition-colors focus:border-foreground/30 dark:focus:border-highlight/25 select-text"
                  spellcheck={false}
                  aria-label={copy.editor.flow.json}
                  value={sourceDraft}
                  onInput={(e) => {
                    setSourceDraft(e.currentTarget.value);
                    setSourceError('');
                  }}
                />
                {sourceError && <div class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{sourceError}</div>}
                <div class="flex justify-end gap-2">
                  <Button variant="ghost" onClick={() => setShowSource(false)}>
                    {copy.common.discard}
                  </Button>
                  <Button onClick={applySource} disabled={sourceDraft === raw}>
                    {copy.editor.flow.applyChanges}
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : (
          <NodeCtx.Provider value={ctx}>
            <div
              class="absolute left-3 top-3 z-10 flex flex-col gap-0.5 rounded-lg border bg-popover/95 p-1 shadow-sm"
              role="toolbar"
              aria-label={copy.editor.flow.addNode}
            >
              {NODE_PALETTE.map((item) => {
                const meta = KIND_META[item.kind];

                return (
                  <Tip key={item.kind} label={copy.editor.flow.addKindTitle(item.label.toLowerCase())}>
                    <button
                      type="button"
                      draggable
                      disabled={!has}
                      aria-label={copy.editor.flow.addKind(item.label.toLowerCase())}
                      onClick={() => addAtCenter(item.kind)}
                      onDragStart={(event) => {
                        event.dataTransfer?.setData(NODE_DRAG_TYPE, item.kind);
                        if (event.dataTransfer) {
                          event.dataTransfer.effectAllowed = 'copy';
                        }
                      }}
                      class="flex cursor-grab items-center gap-1.5 rounded-md px-2 py-1 text-[11px] transition-colors hover:bg-accent active:cursor-grabbing disabled:opacity-50"
                    >
                      {meta ? <meta.Icon size={11} aria-hidden="true" /> : <Plus size={11} aria-hidden="true" />}
                      {item.label}
                    </button>
                  </Tip>
                );
              })}
            </div>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onConnectEnd={onConnectEnd as never}
              onReconnect={onReconnect}
              onMoveStart={(event) => {
                if (event) {
                  userMoved.current = true;
                }

                closeEditors();
              }}
              onNodeClick={closeEditors}
              onNodeDoubleClick={(_event, node) => {
                closeEditors();
                setEditingId(node.id);
              }}
              onEdgeClick={closeEditors}
              onEdgeDoubleClick={(event, edge) => openEdge(edge, event as unknown as MouseEvent)}
              onNodeDragStart={pushHistory}
              onNodeDragStop={(_event, _node, allNodes) => scheduleSave(allNodes as Node<PengyNodeData>[], edges)}
              nodesDraggable
              nodesConnectable
              elementsSelectable
              edgesReconnectable
              snapToGrid={snap}
              snapGrid={SNAP_GRID}
              zoomOnDoubleClick={false}
              deleteKeyCode={null}
              fitView
              proOptions={PRO_OPTIONS}
              className={cn('bg-background', dark && 'dark')}
            >
              <Background gap={20} size={1} />
              <Controls showInteractive={false} />
              {mapVisible && <MiniMap pannable zoomable style={MINIMAP_STYLE} className="!bg-card !border !rounded-md" />}
            </ReactFlow>
          </NodeCtx.Provider>
        )}
      </div>
      <div class="flex h-6 shrink-0 items-center justify-end border-t bg-muted/30 px-3">
        <ArtifactMeta docId={docId} align="end" side="top" />
      </div>
      {historyPresence.mounted && (
        <div
          data-state={historyPresence.state}
          data-side="bottom"
          onAnimationEnd={historyPresence.onAnimationEnd}
          class="popover-motion absolute right-3 top-10 z-20 w-64 origin-top-right rounded-lg border bg-popover p-1 shadow-lg"
        >
          <div class="px-2 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{copy.common.history.earlier}</div>
          {versions.length === 0 && <div class="px-2 py-2 text-xs text-muted-foreground">{copy.common.history.none}</div>}
          <div class="max-h-64 overflow-auto">
            {versions.map((version) => (
              <button
                key={version.id}
                class="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                onClick={async () => {
                  await session?.restore(version.id);
                  flowHistoryOpen.value = false;
                }}
              >
                <span>{copy.common.versionN(version.version)}</span>
                <span class="text-muted-foreground">{ago(version.at)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Editable React Flow editor for `kind: 'flow'` artifacts. */
export function FlowEditor({ dark, docId }: { dark: boolean; docId: number }) {
  return (
    <ReactFlowProvider>
      <FlowCanvas dark={dark} docId={docId} />
    </ReactFlowProvider>
  );
}
