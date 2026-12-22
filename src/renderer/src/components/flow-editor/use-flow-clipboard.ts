import { useRef } from 'preact/hooks';
import type { Edge } from '@xyflow/react';
import { deselect, type FlowNode } from './model';
import type { FlowGraph } from './use-flow-graph';

/** Copy, paste and duplicate of the selected nodes, within this canvas. */
export function useFlowClipboard(graph: FlowGraph) {
  const clip = useRef<{ nodes: FlowNode[]; edges: Edge[] } | null>(null);
  const pasteCount = useRef(0);
  const { nodes, edges } = graph;

  const copySelection = () => {
    const picked = nodes.filter((node) => node.selected);
    if (!picked.length) {
      return false;
    }

    const ids = new Set(picked.map((node) => node.id));
    clip.current = { nodes: picked, edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)) };
    pasteCount.current = 0;

    return true;
  };

  const pasteClipboard = () => {
    const copied = clip.current;
    if (!copied) {
      return;
    }

    graph.history.push();
    const offset = ++pasteCount.current * 32;
    const idMap = new Map(copied.nodes.map((node) => [node.id, `node_${crypto.randomUUID()}`]));
    const added = copied.nodes.map((node) => ({
      ...node,
      id: idMap.get(node.id)!,
      selected: true,
      position: { x: node.position.x + offset, y: node.position.y + offset }
    }));
    const addedEdges = copied.edges.map((e) => ({
      ...e,
      id: crypto.randomUUID(),
      source: idMap.get(e.source)!,
      target: idMap.get(e.target)!,
      selected: false
    }));
    graph.commitGraph([...deselect(nodes), ...added], [...deselect(edges), ...addedEdges]);
  };

  const duplicateSelection = () => {
    if (copySelection()) {
      pasteClipboard();
    }
  };

  const hasCopied = () => !!clip.current;

  return { copySelection, pasteClipboard, duplicateSelection, hasCopied };
}
