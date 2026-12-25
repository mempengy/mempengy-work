import '@xyflow/react/dist/style.css';
import { ReactFlowProvider, useReactFlow } from '@xyflow/react';
import { useRef, useState } from 'preact/hooks';

import { copy } from '../../../src/themes/active';
import { ArtifactMeta } from '../../../src/renderer/src/components/ArtifactMeta';
import { SaveNotice } from '../../../src/renderer/src/components/SaveNotice';
import { useArtifactSession } from '../../../src/renderer/src/components/use-artifact-session';
import { createNodeActions, createPointerActions } from './editor/create-actions';
import { createOpenActions, createSaveActions } from './editor/edit-actions';
import { FlowDiagram } from './editor/FlowDiagram';
import { FlowHistoryMenu } from './editor/FlowHistoryMenu';
import { EdgePopover, NodePopover } from './editor/flow-popovers';
import { FlowSourceView } from './editor/FlowSourceView';
import { FlowToolbar } from './editor/FlowToolbar';
import { handleCanvasKey } from './editor/keyboard';
import { createLayoutActions } from './editor/layout-actions';
import type { Snapshot } from './editor/model';
import { useFlowClipboard } from './editor/use-flow-clipboard';
import { useFlowFraming } from './editor/use-flow-framing';
import { useFlowGraph, type FlowGraph } from './editor/use-flow-graph';
import { useFlowPanels, type FlowPanels } from './editor/use-flow-panels';
import { useFlowSource } from './editor/use-flow-source';
import { useNodeContext } from './editor/use-node-context';
import { useNotice } from './editor/use-notice';
import { usePaneThreadId } from '../../../src/renderer/src/pane-context';

/** Undo and redo of the whole canvas, direction included. */
function createHistoryActions(graph: FlowGraph, panels: FlowPanels) {
  const restore = (snapshot: Snapshot) => {
    if (graph.flowRef.current) {
      graph.flowRef.current = { ...graph.flowRef.current, direction: snapshot.direction };
    }

    panels.setEditingId(null);
    panels.closeEditors();
    graph.commitGraph(snapshot.nodes, snapshot.edges);
  };

  return { undo: () => graph.history.undo(restore), redo: () => graph.history.redo(restore) };
}

/** The state of one flow editor and everything that can be done with it. */
function useFlowEditor(docId: number) {
  const { fitView, screenToFlowPosition } = useReactFlow();
  const session = useArtifactSession(usePaneThreadId(), docId);
  const canvasRef = useRef<HTMLDivElement>(null);
  const panels = useFlowPanels(canvasRef);
  const graph = useFlowGraph(session, canvasRef, () => panels.setEditingId(null));
  const canvasW = useFlowFraming(canvasRef, graph.flowRef, graph.userMoved);
  const { notice, flash } = useNotice();
  const source = useFlowSource(graph, flash);
  const clipboard = useFlowClipboard(graph);

  const creation = { graph, panels, canvasRef, screenToFlowPosition };
  const { createNode, addAtCenter } = createNodeActions(creation);
  const pointer = createPointerActions(creation, createNode);
  const editing = { graph, panels, canvasRef };
  const openActions = createOpenActions(editing);
  const saveActions = createSaveActions(editing, flash);
  const history = createHistoryActions(graph, panels);
  const layout = createLayoutActions(graph, fitView);
  const nodeContext = useNodeContext(graph, panels, openActions);

  const onKeyDown = (e: KeyboardEvent) => {
    if (panels.nodeOpen || panels.edgeDraft || source.showSource) {
      return;
    }

    handleCanvasKey(e, {
      nodes: graph.nodes,
      edges: graph.edges,
      ...history,
      clipboard,
      selectAll: () => graph.setNodes((ns) => ns.map((current) => ({ ...current, selected: true }))),
      removeSelection: () => saveActions.removeSelection(),
      rename: panels.setEditingId,
      openEdge: openActions.openEdge
    });
  };

  return {
    session,
    canvasRef,
    canvasW,
    panels,
    graph,
    notice,
    source,
    addAtCenter,
    pointer,
    openActions,
    saveActions,
    history,
    layout,
    nodeContext,
    onKeyDown
  };
}

/** What the toolbar says: the problem, the last message, or the size of the diagram. */
function describeStatus(graph: FlowGraph, notice: string) {
  if (graph.error) {
    return copy.editor.flow.invalid;
  }

  const stats = graph.nodes.length ? copy.editor.flow.counts(graph.nodes.length, graph.edges.length) : '';

  return notice || stats || copy.editor.flow.interactive;
}

function FlowCanvas({ dark, docId }: { dark: boolean; docId: number }) {
  const editor = useFlowEditor(docId);
  const { session, panels, graph, source, pointer, layout, saveActions } = editor;
  const [snap, setSnap] = useState(false);
  const [showMap, setShowMap] = useState(true);
  const canvasMode = !source.showSource && !graph.error;
  const canvas = {
    has: graph.has,
    history: graph.history.counts,
    direction: graph.direction,
    snap,
    showMap,
    onUndo: editor.history.undo,
    onRedo: editor.history.redo,
    onAddStep: () => editor.addAtCenter('default'),
    onAutoLayout: layout.autoLayout,
    onToggleDirection: layout.toggleDirection,
    onToggleSnap: () => setSnap((isOn) => !isOn),
    onToggleMap: () => setShowMap((isShown) => !isShown),
    onFit: layout.fit
  };

  return (
    <div class="relative flex h-full flex-col">
      {!graph.has && (
        <div class="enter-soft absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 px-8 text-center">
          <div class="text-sm font-medium">{copy.editor.flow.deleted}</div>
          <div class="text-xs text-muted-foreground">{copy.common.closeTab}</div>
        </div>
      )}
      <FlowToolbar
        status={describeStatus(graph, editor.notice)}
        isInvalid={!!graph.error}
        canvas={canvasMode ? canvas : null}
        canCopy={!!graph.raw}
        showSource={source.showSource}
        onCopy={source.copySource}
        onToggleSource={() => (source.showSource ? source.setShowSource(false) : source.openSource())}
      />
      <SaveNotice session={session} />
      <div
        ref={editor.canvasRef}
        tabIndex={-1}
        class="relative min-h-0 flex-1 outline-none"
        onKeyDown={editor.onKeyDown}
        onDblClick={pointer.onDoubleClick}
        onDragOver={pointer.onPaletteDragOver}
        onDrop={pointer.onPaletteDrop}
      >
        <NodePopover panels={panels} onSave={saveActions.saveNode} onDelete={saveActions.deleteNodeFromPopover} />
        <EdgePopover panels={panels} onSave={saveActions.saveEdge} onDelete={saveActions.deleteEdgeFromPopover} />
        {source.showSource || graph.error ? (
          <FlowSourceView raw={graph.raw} error={graph.error} source={source} />
        ) : (
          <FlowDiagram
            graph={graph}
            panels={panels}
            nodeContext={editor.nodeContext}
            pointer={pointer}
            dark={dark}
            snap={snap}
            isMapVisible={showMap && editor.canvasW >= 480}
            onAdd={editor.addAtCenter}
            onOpenEdge={editor.openActions.openEdge}
          />
        )}
      </div>
      <div class="flex h-6 shrink-0 items-center justify-end border-t bg-muted/30 px-3">
        <ArtifactMeta docId={docId} align="end" side="top" />
      </div>
      <FlowHistoryMenu session={session} docId={docId} />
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
