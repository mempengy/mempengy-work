import { useEffect } from 'preact/hooks';
import type { Edge } from '@xyflow/react';
import { parseFlow, type FlowData } from '../../../../src/shared/flow';
import { errorMessage } from '../../../../src/shared/errors';
import type { ArtifactSession } from '../../../../src/renderer/src/components/artifact-session';
import { layoutFlow, type FlowNode } from './model';

type Options = {
  session: ArtifactSession | null;
  artifact: unknown;
  raw: string;
  flowRef: { current: FlowData | null };
  /** The text on the canvas. */
  lastRef: { current: string };
  setNodes: (nodes: FlowNode[]) => void;
  setEdges: (edges: Edge[]) => void;
  setError: (error: string | null) => void;
  onDrawn: () => void;
};

/** Draws the artifact's text whenever it changes from outside the canvas. */
export function useStoredText({ session, artifact, raw, flowRef, lastRef, setNodes, setEdges, setError, onDrawn }: Options) {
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
      onDrawn();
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
    // oxlint-disable-next-line react/exhaustive-deps -- apply only when the source changes; the setters are stable and `applyText` is not
  }, [session, artifact, raw]);
}
