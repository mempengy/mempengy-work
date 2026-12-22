import { errorMessage } from './errors';
// Shared schema & link syntax for interactive React Flow artifacts (`kind: 'flow'`).
// Stored as JSON in the artifact's `markdown` column; linked from doc artifacts with `[[flow:<id>|<title>]]`.

export type FlowDirection = 'TB' | 'LR' | 'BT' | 'RL';
export type FlowNodeKind = 'default' | 'input' | 'output' | 'decision';

export interface FlowNodeData {
  id: string;
  label: string;
  type?: FlowNodeKind;
  description?: string;
  x?: number;
  y?: number;
}

export interface FlowEdgeData {
  id?: string;
  source: string;
  target: string;
  label?: string;
  animated?: boolean;
}

export interface FlowData {
  direction?: FlowDirection;
  nodes: FlowNodeData[];
  edges: FlowEdgeData[];
}

/** Matches a standalone `[[flow:123]]` or `[[flow:123|Title]]` marker, tolerating markdown-escaped brackets. */
export const FLOW_LINK = /^\\?\[\\?\[flow:\s*(\d+)(?:\s*\\?\|\s*([^\]\\]*?))?\s*\\?\]\\?\]$/;

export const flowLinkMarker = (id: number, title?: string) => (title?.trim() ? `[[flow:${id}|${title.replace(/[\[\]|\n]/g, ' ').trim()}]]` : `[[flow:${id}]]`);

export function parseFlowLink(text: string): { id: number; title: string } | null {
  const m = text.trim().match(FLOW_LINK);
  if (!m) {
    return null;
  }

  const id = Number(m[1]);
  if (!Number.isInteger(id) || id <= 0) {
    return null;
  }

  return { id, title: (m[2] ?? '').trim() };
}

/** Validate and normalize a flow payload. Throws a clear message the model can act on. */
export function validateFlow(raw: FlowData): FlowData {
  if (!raw || !Array.isArray(raw.nodes)) {
    throw new Error('Flow must have a nodes array.');
  }

  if (!raw.nodes.length) {
    throw new Error('Flow must have at least one node.');
  }

  const seen = new Set<string>();
  const nodes: FlowNodeData[] = raw.nodes.map((n, i) => {
    const id = String(n?.id ?? '').trim();
    if (!id) {
      throw new Error(`Node at index ${i} is missing an id.`);
    }

    if (seen.has(id)) {
      throw new Error(`Duplicate node id "${id}".`);
    }

    seen.add(id);
    const label = String(n?.label ?? id).trim() || id;
    const out: FlowNodeData = { id, label };
    if (n.type && ['default', 'input', 'output', 'decision'].includes(n.type)) {
      out.type = n.type;
    }

    if (typeof n.description === 'string' && n.description.trim()) {
      out.description = n.description.trim();
    }

    if (typeof n.x === 'number' && Number.isFinite(n.x)) {
      out.x = Math.round(n.x);
    }

    if (typeof n.y === 'number' && Number.isFinite(n.y)) {
      out.y = Math.round(n.y);
    }

    return out;
  });
  const rawEdges = Array.isArray(raw.edges) ? raw.edges : [];
  const edges: FlowEdgeData[] = rawEdges.map((e, i) => {
    const source = String(e?.source ?? '').trim();
    const target = String(e?.target ?? '').trim();
    if (!source || !target) {
      throw new Error(`Edge at index ${i} needs both source and target.`);
    }

    if (!seen.has(source)) {
      throw new Error(`Edge at index ${i} references unknown source node "${source}".`);
    }

    if (!seen.has(target)) {
      throw new Error(`Edge at index ${i} references unknown target node "${target}".`);
    }

    const out: FlowEdgeData = { id: String(e?.id ?? '').trim() || `e_${source}_${target}_${i}`, source, target };
    if (typeof e.label === 'string' && e.label.trim()) {
      out.label = e.label.trim();
    }

    if (typeof e.animated === 'boolean') {
      out.animated = e.animated;
    }

    return out;
  });
  const direction: FlowDirection = raw.direction && ['TB', 'LR', 'BT', 'RL'].includes(raw.direction) ? raw.direction : 'LR';

  return { direction, nodes, edges };
}

export function parseFlow(json: string): FlowData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    throw new Error(`Invalid flow JSON: ${errorMessage(e)}`);
  }

  return validateFlow(parsed as FlowData);
}

export const serializeFlow = (data: FlowData): string => JSON.stringify(validateFlow(data), null, 2);

/** One change to a flow. Node ids name the node; edges are named by their two ends. */
export type FlowOp =
  | { op: 'add_node'; node: FlowNodeData }
  | { op: 'update_node'; id: string; changes: Partial<Omit<FlowNodeData, 'id'>> }
  | { op: 'remove_node'; id: string }
  | { op: 'add_edge'; edge: FlowEdgeData }
  | { op: 'remove_edge'; source: string; target: string };

/**
 * Applies the ops in order to a copy of the flow. An op that cannot apply throws a message the model can act on, and then
 * nothing is returned, so a patch is all or nothing. Removing a node removes its edges. Positions of other nodes are kept.
 */
export function applyFlowOps(flow: FlowData, ops: FlowOp[]): FlowData {
  let nodes = flow.nodes.map((n) => ({ ...n }));
  let edges = flow.edges.map((e) => ({ ...e }));
  const has = (id: string) => nodes.some((n) => n.id === id);
  const unknown = (i: number, id: string) => new Error(`Change ${i + 1}: there is no node with id "${id}". Check the node ids in the flow.`);
  ops.forEach((o, i) => {
    switch (o.op) {
      case 'add_node': {
        if (has(o.node.id)) {
          throw new Error(`Change ${i + 1}: a node with id "${o.node.id}" already exists. Use update_node to change it.`);
        }

        nodes.push({ ...o.node });
        break;
      }

      case 'update_node': {
        const n = nodes.find((x) => x.id === o.id);
        if (!n) {
          throw unknown(i, o.id);
        }

        Object.assign(n, o.changes);
        break;
      }

      case 'remove_node': {
        if (!has(o.id)) {
          throw unknown(i, o.id);
        }

        nodes = nodes.filter((n) => n.id !== o.id);
        edges = edges.filter((e) => e.source !== o.id && e.target !== o.id);
        break;
      }

      case 'add_edge': {
        if (!has(o.edge.source)) {
          throw unknown(i, o.edge.source);
        }

        if (!has(o.edge.target)) {
          throw unknown(i, o.edge.target);
        }

        edges.push({ ...o.edge });
        break;
      }

      case 'remove_edge': {
        const before = edges.length;
        edges = edges.filter((e) => !(e.source === o.source && e.target === o.target));
        if (edges.length === before) {
          throw new Error(`Change ${i + 1}: there is no edge from "${o.source}" to "${o.target}".`);
        }

        break;
      }
    }
  });

  return { direction: flow.direction, nodes, edges };
}
