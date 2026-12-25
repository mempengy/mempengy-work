import { useEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import { useEdgesState, useNodesState, useReactFlow, type Edge } from '@xyflow/react';
import { serializeFlow, type FlowData } from '../../../../src/shared/flow';
import type { ArtifactSession } from '../../../../src/renderer/src/components/artifact-session';
import { deselect, toFlowData, type FlowNode, type Snapshot } from './model';
import { useFlowHistory } from './use-flow-history';
import { useStoredText } from './use-stored-text';

/** Gives the canvas the focus back after a change that took away the focused element. */
function useRefocus(canvasRef: RefObject<HTMLDivElement | null>, nodes: FlowNode[], edges: Edge[]) {
  const wantRefocus = useRef(false);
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
    // oxlint-disable-next-line react/exhaustive-deps -- only a change of the graph can lose the focus
  }, [nodes, edges]);

  const requestRefocus = () => {
    wantRefocus.current = true;
  };

  return { refocusCanvas, requestRefocus };
}

export type FlowGraph = ReturnType<typeof useFlowGraph>;

/** The nodes and connections on the canvas, kept in step with the artifact's text. */
export function useFlowGraph(session: ArtifactSession | null, canvasRef: RefObject<HTMLDivElement | null>, stopEditing: () => void) {
  const { fitView } = useReactFlow();
  const { artifact = null, draft: raw = '', loaded = !session } = session?.state.value ?? {};
  const has = !!artifact || !loaded;
  const [error, setError] = useState<string | null>(null);
  const flowRef = useRef<FlowData | null>(null);
  const lastRef = useRef('');
  const userMoved = useRef(false);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const direction = flowRef.current?.direction ?? 'LR';
  const snapshot = (): Snapshot => ({ nodes: deselect(nodes), edges: deselect(edges), direction: flowRef.current?.direction ?? 'LR' });
  const history = useFlowHistory(snapshot);
  useStoredText({
    session,
    artifact,
    raw,
    flowRef,
    lastRef,
    setNodes,
    setEdges,
    setError,
    onDrawn: () => {
      stopEditing();
      history.reset();
      userMoved.current = false;
      requestAnimationFrame(() => fitView({ padding: 0.2, duration: 250 }));
    }
  });

  const scheduleSave = (nextNodes: FlowNode[], nextEdges: Edge[]) => {
    if (!session || !flowRef.current) {
      return;
    }

    const flow = toFlowData(flowRef.current.direction ?? 'LR', nextNodes, nextEdges);
    const json = serializeFlow(flow);
    flowRef.current = flow;
    lastRef.current = json;
    session.edit(json);
  };

  const { refocusCanvas, requestRefocus } = useRefocus(canvasRef, nodes, edges);

  const commitGraph = (nextNodes: FlowNode[], nextEdges: Edge[]) => {
    setNodes(nextNodes);
    setEdges(nextEdges);
    scheduleSave(nextNodes, nextEdges);
    // Removing the focused node would otherwise drop focus to <body> and break keyboard shortcuts.
    requestRefocus();
  };

  return {
    raw,
    has,
    error,
    nodes,
    edges,
    direction,
    flowRef,
    userMoved,
    history,
    setNodes,
    setEdges,
    onNodesChange,
    onEdgesChange,
    scheduleSave,
    commitGraph,
    refocusCanvas
  };
}
