import { ArrowRightLeft, Code2, Copy, Eye, LayoutGrid, Magnet, Map as MapIcon, Maximize2, Plus, Redo2, Undo2 } from 'lucide-react';
import type { FlowDirection } from '@mempengy/shared/features/flow/common/flow';
import { cn } from '@mempengy/feature-api/renderer';

import { copy as flowCopy } from '@mempengy/shared/features/flow/copy';
import { Tip } from '@mempengy/ui/components/ui/tooltip';
import { DIRECTION_NAME } from './model';

function ToolButton({
  title,
  onClick,
  disabled,
  active,
  children
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Tip label={title}>
      <button
        type="button"
        aria-label={title}
        aria-pressed={active === undefined ? undefined : active}
        disabled={disabled}
        onClick={onClick}
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40',
          active && 'bg-accent text-foreground'
        )}
      >
        {children}
      </button>
    </Tip>
  );
}

type CanvasControls = {
  has: boolean;
  history: { undo: number; redo: number };
  direction: FlowDirection;
  snap: boolean;
  showMap: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onAddStep: () => void;
  onAutoLayout: () => void;
  onToggleDirection: () => void;
  onToggleSnap: () => void;
  onToggleMap: () => void;
  onFit: () => void;
};

/** The buttons that only act on the drawn diagram. */
function CanvasButtons(props: CanvasControls) {
  const { has, history, direction, snap, showMap } = props;

  return (
    <>
      <ToolButton title={flowCopy.editor.undo} onClick={props.onUndo} disabled={!has || !history.undo}>
        <Undo2 size={14} />
      </ToolButton>
      <ToolButton title={flowCopy.editor.redo} onClick={props.onRedo} disabled={!has || !history.redo}>
        <Redo2 size={14} />
      </ToolButton>
      <span className="mx-0.5 h-4 w-px shrink-0 bg-border" />
      <ToolButton title={flowCopy.editor.addStep} onClick={props.onAddStep} disabled={!has}>
        <Plus size={14} />
      </ToolButton>
      <ToolButton title={flowCopy.editor.autoLayout} onClick={props.onAutoLayout} disabled={!has}>
        <LayoutGrid size={14} />
      </ToolButton>
      <ToolButton title={flowCopy.editor.layoutDirection(DIRECTION_NAME[direction])} onClick={props.onToggleDirection} disabled={!has}>
        <ArrowRightLeft size={14} className={direction === 'TB' || direction === 'BT' ? 'rotate-90' : ''} />
      </ToolButton>
      <ToolButton title={flowCopy.editor.snap} onClick={props.onToggleSnap} active={snap}>
        <Magnet size={14} />
      </ToolButton>
      <ToolButton title={flowCopy.editor.minimap} onClick={props.onToggleMap} active={showMap}>
        <MapIcon size={14} />
      </ToolButton>
      <ToolButton title={flowCopy.editor.fit} onClick={props.onFit}>
        <Maximize2 size={14} />
      </ToolButton>
    </>
  );
}

/** The status line and buttons above the canvas. `canvas` is absent while the JSON or an error is shown. */
export function FlowToolbar({
  status,
  isInvalid,
  canvas,
  canCopy,
  showSource,
  onCopy,
  onToggleSource
}: {
  status: string;
  isInvalid: boolean;
  canvas: CanvasControls | null;
  canCopy: boolean;
  showSource: boolean;
  onCopy: () => void;
  onToggleSource: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1 border-b bg-muted/30 px-3 py-1.5">
      <Tip label={status}>
        <span className={cn('min-w-0 flex-1 truncate text-[11px] text-muted-foreground', isInvalid && 'text-destructive')} aria-live="polite">
          {status}
        </span>
      </Tip>
      {canvas && <CanvasButtons {...canvas} />}
      <ToolButton title={flowCopy.editor.copyJson} onClick={onCopy} disabled={!canCopy}>
        <Copy size={14} />
      </ToolButton>
      <ToolButton title={showSource ? flowCopy.editor.showCanvas : flowCopy.editor.editJson} onClick={onToggleSource} active={showSource}>
        {showSource ? <Eye size={14} /> : <Code2 size={14} />}
      </ToolButton>
    </div>
  );
}
