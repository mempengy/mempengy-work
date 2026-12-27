import { useState } from 'preact/hooks';
import { useReactFlow } from '@xyflow/react';
import { parseFlow } from '@mempengy/shared/features/flow/common/flow';
import { errorMessage } from '@mempengy/shared/feature-api/shared';
import { copy as flowCopy } from '@mempengy/shared/features/flow/copy';
import { layoutFlow } from './model';
import type { FlowGraph } from './use-flow-graph';

export type FlowSource = ReturnType<typeof useFlowSource>;

/** The JSON view of the diagram: editing it, applying it and copying it. */
export function useFlowSource(graph: FlowGraph, flash: (message: string) => void) {
  const { fitView } = useReactFlow();
  const [showSource, setShowSource] = useState(false);
  const [sourceDraft, setSourceDraft] = useState('');
  const [sourceError, setSourceError] = useState('');
  const { raw } = graph;

  const openSource = () => {
    setSourceDraft(raw);
    setSourceError('');
    setShowSource(true);
  };

  const applySource = () => {
    try {
      const parsed = parseFlow(sourceDraft);
      graph.history.push();
      graph.flowRef.current = parsed;
      const next = layoutFlow(parsed, false);
      graph.commitGraph(next.nodes, next.edges);
      setSourceError('');
      setShowSource(false);
      graph.userMoved.current = false;
      requestAnimationFrame(() => fitView({ padding: 0.2, duration: 250 }));
    } catch (e) {
      setSourceError(errorMessage(e));
    }
  };

  const copySource = () => {
    void navigator.clipboard?.writeText(showSource ? sourceDraft : raw).then(() => flash(flowCopy.editor.jsonCopied));
  };

  const editSource = (text: string) => {
    setSourceDraft(text);
    setSourceError('');
  };

  return { showSource, setShowSource, sourceDraft, sourceError, openSource, applySource, copySource, editSource };
}
