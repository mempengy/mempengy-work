import { ArrowRightLeft, Code2, Copy, Eye, LayoutGrid, Magnet, Map as MapIcon, Maximize2, Plus, Redo2, Undo2 } from 'lucide-preact';
import type { FlowDirection } from '../../../../src/shared/flow';
import { cn } from '../../../../src/renderer/src/lib/utils';
import { copy } from '../../../../src/themes/active';
import { Tip } from '../../../../src/renderer/src/components/ui/tooltip';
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
  children: preact.ComponentChildren;
}) {
  return (
    <Tip label={title}>
      <button
        type="button"
        aria-label={title}
        aria-pressed={active === undefined ? undefined : active}
        disabled={disabled}
        onClick={onClick}
        class={cn(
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
      <ToolButton title={copy.editor.flow.undo} onClick={props.onUndo} disabled={!has || !history.undo}>
        <Undo2 size={14} />
      </ToolButton>
      <ToolButton title={copy.editor.flow.redo} onClick={props.onRedo} disabled={!has || !history.redo}>
        <Redo2 size={14} />
      </ToolButton>
      <span class="mx-0.5 h-4 w-px shrink-0 bg-border" />
      <ToolButton title={copy.editor.flow.addStep} onClick={props.onAddStep} disabled={!has}>
        <Plus size={14} />
      </ToolButton>
      <ToolButton title={copy.editor.flow.autoLayout} onClick={props.onAutoLayout} disabled={!has}>
        <LayoutGrid size={14} />
      </ToolButton>
      <ToolButton title={copy.editor.flow.layoutDirection(DIRECTION_NAME[direction])} onClick={props.onToggleDirection} disabled={!has}>
        <ArrowRightLeft size={14} class={direction === 'TB' || direction === 'BT' ? 'rotate-90' : ''} />
      </ToolButton>
      <ToolButton title={copy.editor.flow.snap} onClick={props.onToggleSnap} active={snap}>
        <Magnet size={14} />
      </ToolButton>
      <ToolButton title={copy.editor.flow.minimap} onClick={props.onToggleMap} active={showMap}>
        <MapIcon size={14} />
      </ToolButton>
      <ToolButton title={copy.editor.flow.fit} onClick={props.onFit}>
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
    <div class="flex shrink-0 items-center gap-1 border-b bg-muted/30 px-3 py-1.5">
      <Tip label={status}>
        <span class={cn('min-w-0 flex-1 truncate text-[11px] text-muted-foreground', isInvalid && 'text-destructive')} aria-live="polite">
          {status}
        </span>
      </Tip>
      {canvas && <CanvasButtons {...canvas} />}
      <ToolButton title={copy.editor.flow.copyJson} onClick={onCopy} disabled={!canCopy}>
        <Copy size={14} />
      </ToolButton>
      <ToolButton title={showSource ? copy.editor.flow.showCanvas : copy.editor.flow.editJson} onClick={onToggleSource} active={showSource}>
        {showSource ? <Eye size={14} /> : <Code2 size={14} />}
      </ToolButton>
    </div>
  );
}
