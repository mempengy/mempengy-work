import type { useReactFlow } from '@xyflow/react';
import type { FlowData } from '@mempengy/shared/features/flow/common/flow';
import { layoutFlow } from './model';
import type { FlowGraph } from './use-flow-graph';

/** Fitting the view, arranging the nodes and turning the diagram. */
export function createLayoutActions(graph: FlowGraph, fitView: ReturnType<typeof useReactFlow>['fitView']) {
  const { flowRef, userMoved } = graph;

  const fit = () => {
    userMoved.current = false;
    void fitView({ padding: 0.2, duration: 250 });
  };

  const relayout = (flow: FlowData) => {
    graph.history.push();
    flowRef.current = flow;
    const next = layoutFlow(flow, true);
    graph.commitGraph(next.nodes, next.edges);
    userMoved.current = false;
    requestAnimationFrame(() => fitView({ padding: 0.2, duration: 300 }));
  };

  const autoLayout = () => flowRef.current && relayout(flowRef.current);

  const toggleDirection = () => {
    if (!flowRef.current) {
      return;
    }

    relayout({ ...flowRef.current, direction: graph.direction === 'LR' ? 'TB' : 'LR' });
  };

  return { fit, autoLayout, toggleDirection };
}
