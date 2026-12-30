import { Background, Controls, MiniMap, ReactFlow, type Edge } from '@xyflow/react';
import { Plus } from 'lucide-react';
import type { FlowNodeKind } from '@mempengy/shared/features/flow/common/flow';
import { cn } from '@mempengy/feature-api/renderer';
import { copy as flowCopy } from '@mempengy/shared/features/flow/copy';
import { Tip } from '@mempengy/ui/components/ui/tooltip';
import type { createPointerActions } from './create-actions';
import { NODE_DRAG_TYPE, NODE_PALETTE, type FlowNode } from './model';
import { KIND_META, NodeCtx, nodeTypes, type NodeActions } from './PengyNode';
import type { FlowGraph } from './use-flow-graph';
import type { FlowPanels } from './use-flow-panels';

const SNAP_GRID: [number, number] = [10, 10];
const PRO_OPTIONS = { hideAttribution: true };
const MINIMAP_STYLE = { width: 120, height: 80 };

/** The buttons that add a node, by click or by dragging it onto the canvas. */
function NodePalette({ isDisabled, onAdd }: { isDisabled: boolean; onAdd: (kind: FlowNodeKind) => void }) {
  return (
    <div
      className="absolute left-3 top-3 z-10 flex flex-col gap-0.5 rounded-lg border bg-popover/95 p-1 shadow-sm"
      role="toolbar"
      aria-label={flowCopy.editor.addNode}
    >
      {NODE_PALETTE.map((item) => {
        const meta = KIND_META[item.kind];

        return (
          <Tip key={item.kind} label={flowCopy.editor.addKindTitle(item.label.toLowerCase())}>
            <button
              type="button"
              draggable
              disabled={isDisabled}
              aria-label={flowCopy.editor.addKind(item.label.toLowerCase())}
              onClick={() => onAdd(item.kind)}
              onDragStart={(event) => {
                event.dataTransfer?.setData(NODE_DRAG_TYPE, item.kind);
                if (event.dataTransfer) {
                  event.dataTransfer.effectAllowed = 'copy';
                }
              }}
              className="flex cursor-grab items-center gap-1.5 rounded-md px-2 py-1 text-[11px] transition-colors hover:bg-accent active:cursor-grabbing disabled:opacity-50"
            >
              {meta ? <meta.Icon size={11} aria-hidden="true" /> : <Plus size={11} aria-hidden="true" />}
              {item.label}
            </button>
          </Tip>
        );
      })}
    </div>
  );
}

export function FlowDiagram({
  graph,
  panels,
  nodeContext,
  pointer,
  dark,
  snap,
  isMapVisible,
  onAdd,
  onOpenEdge
}: {
  graph: FlowGraph;
  panels: FlowPanels;
  nodeContext: NodeActions;
  pointer: ReturnType<typeof createPointerActions>;
  dark: boolean;
  snap: boolean;
  isMapVisible: boolean;
  onAdd: (kind: FlowNodeKind) => void;
  onOpenEdge: (edge: Edge, event: MouseEvent) => void;
}) {
  const { closeEditors, setEditingId } = panels;

  return (
    <NodeCtx.Provider value={nodeContext}>
      <NodePalette isDisabled={!graph.has} onAdd={onAdd} />
      <ReactFlow
        nodes={graph.nodes}
        edges={graph.edges}
        nodeTypes={nodeTypes}
        onNodesChange={graph.onNodesChange}
        onEdgesChange={graph.onEdgesChange}
        onConnect={pointer.onConnect}
        onConnectEnd={pointer.onConnectEnd as never}
        onReconnect={pointer.onReconnect}
        onMoveStart={(event) => {
          if (event) {
            graph.userMoved.current = true;
          }

          closeEditors();
        }}
        onNodeClick={closeEditors}
        onNodeDoubleClick={(_event, node) => {
          closeEditors();
          setEditingId(node.id);
        }}
        onEdgeClick={closeEditors}
        onEdgeDoubleClick={(event, edge) => onOpenEdge(edge, event as unknown as MouseEvent)}
        onNodeDragStart={graph.history.push}
        onNodeDragStop={(_event, _node, allNodes) => graph.scheduleSave(allNodes as FlowNode[], graph.edges)}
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
        {isMapVisible && <MiniMap pannable zoomable style={MINIMAP_STYLE} className="!bg-card !border !rounded-md" />}
      </ReactFlow>
    </NodeCtx.Provider>
  );
}
