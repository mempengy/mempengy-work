import { useRef } from 'preact/hooks';
import { copySelected, pasteCopied, type Graph } from './graph-edits';
import type { FlowGraph } from './use-flow-graph';

/** Copy, paste and duplicate of the selected nodes, within this canvas. */
export function useFlowClipboard(graph: FlowGraph) {
  const clip = useRef<Graph | null>(null);
  const pasteCount = useRef(0);

  const copySelection = () => {
    const copied = copySelected(graph);
    if (!copied) {
      return false;
    }

    clip.current = copied;
    pasteCount.current = 0;

    return true;
  };

  const pasteClipboard = () => {
    if (!clip.current) {
      return;
    }

    graph.history.push();
    const next = pasteCopied(graph, clip.current, ++pasteCount.current);
    graph.commitGraph(next.nodes, next.edges);
  };

  const duplicateSelection = () => {
    if (copySelection()) {
      pasteClipboard();
    }
  };

  const hasCopied = () => !!clip.current;

  return { copySelection, pasteClipboard, duplicateSelection, hasCopied };
}
