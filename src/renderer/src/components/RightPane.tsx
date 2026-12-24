import { Maximize2, Minimize2 } from 'lucide-preact';
import { useEffect } from 'preact/hooks';
import { activeId, activeThread } from '@/state';
import { isTabOffered } from '@/chat-slots';
import { clamp, dragging, HEADER_COLLAPSED_PL, HEADER_RIGHT_CLEARANCE, PANE, paneFullWidth, paneMaxW, overlayMode, paneOpen, paneW, setPaneFullWidth, vw, windowResizing } from '@/layout';
import { useDocSync } from '@/docs';
import { closeBrowserView } from '@/browser';
import { closeTab, isContribTab, keyOf, layoutOf, reopenTab, type Tab } from '@/tabs';
import { featureTab } from '@/contrib-host/registry';
import { Button } from './ui/button';
import { ResizeHandle } from './ui/resize';
import { Tip } from './ui/tooltip';
import { cn } from '@/lib/utils';
import { copy } from '../../../themes/active';
import { EmptyState } from './rightpane/EmptyState';
import { OpenMenu } from './rightpane/OpenMenu';
import { PaneActions } from './rightpane/PaneActions';
import { TabStrip } from './rightpane/TabStrip';
import { TabBody } from './rightpane/TabBody';

/** Shift+Cmd+T brings back the last closed tab, like a browser. */
function useReopenTabShortcut(id: string | null) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 't' && id && paneOpen.value) {
        e.preventDefault();
        reopenTab(id, (tab) => isTabOffered(tab.kind, activeThread()));
      }
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [id]);
}

function closePaneTab(id: string | null, tab: Tab) {
  if (!id) {
    return;
  }

  closeTab(id, keyOf(tab));
  if (tab.kind === 'browser') {
    closeBrowserView(tab.id);
  }

  if (isContribTab(tab)) {
    featureTab(tab.kind)?.onClose?.(tab);
  }
}

function closeOtherPaneTabs(id: string | null, layout: ReturnType<typeof layoutOf>, keep: Tab) {
  if (!id) {
    return;
  }

  const keepKey = keyOf(keep);
  for (const tab of layout.open) {
    if (keyOf(tab) !== keepKey) {
      closePaneTab(id, tab);
    }
  }
}

function paneClass(open: boolean) {
  const isOverlay = overlayMode();

  return cn(
    'relative shrink-0 border-l bg-card',
    !open && 'pointer-events-none',
    isOverlay && 'fixed inset-y-0 right-0 z-40',
    isOverlay && open && 'shadow-popover',
    !dragging.value && !windowResizing.value && 'transition-[width,opacity,border-color] duration-[400ms] ease-[var(--ease)] motion-reduce:transition-none'
  );
}

function FullWidthButton({ id, fullWidth }: { id: string | null; fullWidth: boolean }) {
  const label = fullWidth ? copy.app.restorePanel : copy.app.expandPanel;
  const title = fullWidth ? copy.app.restorePanelTitle : copy.app.expandPanelTitle;

  return (
    <Tip label={title} side="bottom">
      <Button
        variant="ghost"
        size={fullWidth ? 'sm' : 'icon'}
        class={cn(
          'no-drag relative shrink-0 transition-[padding,background-color,color] duration-200 ease-[var(--ease)] motion-reduce:transition-none',
          fullWidth && 'h-7 gap-1.5 bg-accent px-2 text-xs font-medium text-primary hover:bg-accent/80'
        )}
        aria-label={label}
        aria-pressed={fullWidth}
        onClick={() => setPaneFullWidth(id, !fullWidth)}
      >
        <span class="relative flex size-3.5 shrink-0 items-center justify-center">
          <Maximize2
            size={14}
            class={cn(
              'absolute transition-[opacity,transform] duration-200 ease-[var(--ease)] motion-reduce:transition-none',
              fullWidth ? 'scale-75 rotate-45 opacity-0' : 'scale-100 rotate-0 opacity-100'
            )}
          />
          <Minimize2
            size={14}
            class={cn(
              'absolute transition-[opacity,transform] duration-200 ease-[var(--ease)] motion-reduce:transition-none',
              fullWidth ? 'scale-100 rotate-0 opacity-100' : 'scale-75 -rotate-45 opacity-0'
            )}
          />
        </span>
        {fullWidth && <span class="enter-soft whitespace-nowrap">{copy.app.restorePanel}</span>}
      </Button>
    </Tip>
  );
}

interface PaneHeaderProps {
  id: string | null;
  layout: ReturnType<typeof layoutOf>;
  active: Tab | null;
  width: number;
  open: boolean;
  fullWidth: boolean;
}

function PaneHeader({ id, layout, active, width, open, fullWidth }: PaneHeaderProps) {
  return (
    <div class="flex h-12 shrink-0 items-center gap-1 border-b">
      {/* Drag only the empty bits. A no-drag scroll strip lets its scrolled-away tabs punch holes in the middle pane's header. */}
      <div
        class={cn(
          'h-full shrink-0',
          !dragging.value && !windowResizing.value && 'transition-[width] duration-[400ms] ease-[var(--ease)] motion-reduce:transition-none',
          open && 'drag'
        )}
        style={{ width: fullWidth ? HEADER_COLLAPSED_PL : 12 }}
      />
      <TabStrip
        id={id}
        layout={layout}
        width={width}
        onClose={(tab) => closePaneTab(id, tab)}
        onCloseOther={(tab) => closeOtherPaneTabs(id, layout, tab)}
      />
      {id && <OpenMenu id={id} browserTabId={active?.kind === 'browser' ? active.id : undefined} />}
      <div class={cn('h-full min-w-2 flex-1', open && 'drag')} />
      <PaneActions active={active} threadId={id} />
      {!overlayMode() || fullWidth ? <FullWidthButton id={id} fullWidth={fullWidth} /> : null}
      <div class={cn('h-full shrink-0', open && 'drag')} style={{ width: HEADER_RIGHT_CLEARANCE }} />
    </div>
  );
}

export function RightPane({ open, dark }: { open: boolean; dark: boolean }) {
  const fullWidth = open && paneFullWidth.value;
  // Whole pixels: the native browser view can't sit on a fraction, and rounding it would overlap the border.
  const width = Math.round(fullWidth ? vw.value : Math.min(paneW.value, paneMaxW()));
  useDocSync();
  const id = activeId.value;
  const lay = layoutOf(id);
  const active = lay.open.find((tab) => keyOf(tab) === lay.active) ?? null;
  useReopenTabShortcut(id);

  return (
    <div class={paneClass(open)} style={{ width: open ? width : 0, opacity: open ? 1 : 0, borderLeftWidth: open && !fullWidth ? 1 : 0 }}>
      {open && !fullWidth && (
        <ResizeHandle
          edge="left"
          onDrag={(clientX) => (paneW.value = clamp(vw.value - clientX, PANE.min, paneMaxW()))}
          onReset={() => (paneW.value = PANE.def)}
        />
      )}
      {/* Clip, not hidden: a hidden box can still be scrolled (by scrollIntoView or focus), sliding the native browser view over the border. */}
      <div class="h-full overflow-clip">
        {/* The border takes 1px of the pane's width when split. */}
        <div class="flex h-full flex-col" style={{ width: fullWidth ? '100%' : width - 1 }}>
          <PaneHeader id={id} layout={lay} active={active} width={width} open={open} fullWidth={fullWidth} />
          <div class="min-h-0 flex-1">
            {active && <TabBody tab={active} threadId={id} open={open} dark={dark} />}
            {!active && id && <EmptyState id={id} />}
          </div>
        </div>
      </div>
    </div>
  );
}
