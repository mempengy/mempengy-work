import { createContext } from 'preact';
import { useContext, useEffect, useRef } from 'preact/hooks';
import { Handle, type Node, type NodeProps } from '@xyflow/react';
import { GitBranch, LogIn, LogOut, Settings2 } from 'lucide-preact';
import type { FlowNodeKind } from '@mempengy/shared/features/flow/common/flow';
import { cn } from '@mempengy/feature-api/renderer';
import { Tip } from '@mempengy/ui/components/ui/tooltip';

import { copy as flowCopy } from '@mempengy/shared/features/flow/copy';
import { sourcePos, targetPos, type PengyNodeData } from './model';

export type NodeActions = {
  editingId: string | null;
  rename: (id: string, label: string) => void;
  stopEdit: () => void;
  openDetails: (id: string, event: MouseEvent) => void;
};

/** Actions the custom node needs from the canvas (inline rename, details popover). */
export const NodeCtx = createContext<NodeActions>({ editingId: null, rename: () => {}, stopEdit: () => {}, openDetails: () => {} });

export const KIND_META: Partial<Record<FlowNodeKind, { label: string; Icon: typeof LogIn }>> = {
  input: { label: flowCopy.editor.kind.input, Icon: LogIn },
  decision: { label: flowCopy.editor.kind.decision, Icon: GitBranch },
  output: { label: flowCopy.editor.kind.output, Icon: LogOut }
};

/** The label while it is being renamed. It mounts when editing starts and leaves when it stops. */
function NodeLabelInput({ id, label }: { id: string; label: string }) {
  const ctx = useContext(NodeCtx);
  const inputRef = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    done.current = false;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const commit = () => {
    if (done.current) {
      return;
    }

    done.current = true;
    ctx.rename(id, inputRef.current?.value ?? label);
  };

  return (
    <input
      ref={inputRef}
      class="nodrag nopan nowheel w-full rounded border-0 bg-background px-1 py-0.5 text-xs font-medium outline-none ring-1 ring-primary/60"
      defaultValue={label}
      aria-label={flowCopy.editor.nodeLabel}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          done.current = true;
          ctx.stopEdit();
        }
      }}
      onBlur={commit}
    />
  );
}

export function PengyNode({ id, data: nodeData, selected }: NodeProps<Node<PengyNodeData>>) {
  const ctx = useContext(NodeCtx);
  const kind = nodeData.kind ?? 'default';
  const dir = nodeData.direction ?? 'LR';
  const editing = ctx.editingId === id;
  const meta = KIND_META[kind];

  return (
    <div
      class={cn(
        'group relative min-w-[160px] max-w-[240px] rounded-lg border bg-card px-3.5 py-2.5 text-card-foreground shadow-sm transition-shadow',
        kind === 'input' && 'border-primary/60 bg-primary/5',
        kind === 'output' && 'border-success/60 bg-success/5',
        kind === 'decision' && 'border-warning/70 bg-warning/10',
        selected && 'ring-2 ring-primary/40'
      )}
    >
      <Handle type="target" position={targetPos(dir)} class="!size-2 !border-card !bg-muted-foreground/60" />
      {meta && (
        <div class="mb-0.5 flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          <meta.Icon size={10} aria-hidden="true" />
          {meta.label}
        </div>
      )}
      {editing ? <NodeLabelInput id={id} label={nodeData.label} /> : <div class="text-xs font-medium leading-snug">{nodeData.label}</div>}
      {nodeData.description && <div class="mt-0.5 text-[11px] leading-snug text-muted-foreground">{nodeData.description}</div>}
      {selected && !editing && (
        <Tip label={flowCopy.editor.editDetails}>
          <button
            type="button"
            class="nodrag nopan absolute -right-2 -top-2 flex size-5 items-center justify-center rounded-full border bg-popover text-muted-foreground shadow-sm hover:text-foreground"
            aria-label={flowCopy.editor.editDetailsTitle}
            onClick={(e) => {
              e.stopPropagation();
              ctx.openDetails(id, e as unknown as MouseEvent);
            }}
          >
            <Settings2 size={11} />
          </button>
        </Tip>
      )}
      <Handle type="source" position={sourcePos(dir)} class="!size-2 !border-card !bg-muted-foreground/60" />
    </div>
  );
}

export const nodeTypes = { pengy: PengyNode };
