import { useMemo, useRef } from 'preact/hooks';
import type { createOpenActions } from './edit-actions';
import type { FlowGraph } from './use-flow-graph';
import type { FlowPanels } from './use-flow-panels';

/** What the nodes can ask of the canvas. It changes only with the node being renamed, and always calls the latest actions. */
export function useNodeContext(graph: FlowGraph, panels: FlowPanels, actions: ReturnType<typeof createOpenActions>) {
  const renameRef = useRef(actions.renameNode);
  renameRef.current = actions.renameNode;
  const openDetailsRef = useRef(actions.openDetails);
  openDetailsRef.current = actions.openDetails;
  const { editingId, setEditingId } = panels;

  return useMemo(
    () => ({
      editingId,
      rename: (nodeId: string, label: string) => renameRef.current(nodeId, label),
      stopEdit: () => {
        setEditingId(null);
        graph.refocusCanvas();
      },
      openDetails: (nodeId: string, event: MouseEvent) => openDetailsRef.current(nodeId, event)
    }),
    // oxlint-disable-next-line react/exhaustive-deps -- the setter is stable, and refocusing goes through a ref
    [editingId]
  );
}
