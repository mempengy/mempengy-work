import { Maximize2, Minimize2, PanelRight } from 'lucide-preact';
import { useEffect } from 'preact/hooks';
import { isTabOffered } from '@/chat-slots';
import { usePaneContext, usePaneId, usePaneThread, usePaneThreadId } from '@/pane-context';
import { usePaneView } from './pane-view';
import {
  clamp,
  dragging,
  HEADER_COLLAPSED_PL,
  PANE,
  isPaneFullWidth,
  isPaneShown,
  paneMaxW,
  overlayMode,
  paneW,
  setPaneFullWidth,
  sidebarOpen,
  vw,
  windowResizing
} from '@/layout';
import { useDocSync } from '@/docs';
import { closeBrowserView } from '@/browser';
import { closeTab, isContribTab, isTabOpenElsewhere, keyOf, layoutOf, reopenTab, type Tab } from '@/tabs';
import { featureTab } from '@/contrib-host/registry';
import { Button } from './ui/button';
import { ResizeHandle } from './ui/resize';
import { Tip } from './ui/tooltip';
import { cn } from '@/lib/utils';
import { paneFor } from '@/state/pane-workspace';
import { copy } from '../../../themes/active';
import { EmptyState } from './rightpane/EmptyState';
import { OpenMenu } from './rightpane/OpenMenu';
import { PaneActions } from './rightpane/PaneActions';
import { TabStrip } from './rightpane/TabStrip';
import { useStripShown } from './rightpane/TabChip';
import { TabBody } from './rightpane/TabBody';
import type { ThreadRow } from '../../../shared/ipc';

/** Shift+Cmd+T brings back the last closed tab, like a browser. */
function useReopenTabShortcut(id: string | null, thread: ThreadRow | undefined, isFocused: boolean) {
  const paneId = usePaneId();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 't' && id && isFocused && isPaneShown(id, paneId)) {
        e.preventDefault();
        reopenTab(id, (tab) => isTabOffered(tab.kind, thread), paneId);
      }
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [id, thread, isFocused, paneId]);
}

function closePaneTab(id: string | null, tab: Tab, paneId: string | undefined) {
  if (!id) {
    return;
  }

  closeTab(id, keyOf(tab), paneId);
  // Another split pane on the chat may still show the page.
  if (tab.kind === 'browser' && !isTabOpenElsewhere(id, keyOf(tab), paneId)) {
    closeBrowserView(tab.id);
  }

  if (isContribTab(tab)) {
    featureTab(tab.kind)?.onClose?.(tab);
  }
}

function closeOtherPaneTabs(id: string | null, layout: ReturnType<typeof layoutOf>, keep: Tab, paneId: string | undefined) {
  if (!id) {
    return;
  }

  const keepKey = keyOf(keep);
  for (const tab of layout.open) {
    if (keyOf(tab) !== keepKey) {
      closePaneTab(id, tab, paneId);
    }
  }
}

function paneClass(open: boolean, isOverlay: boolean) {
  return cn(
    'relative shrink-0 border-l bg-card',
    !open && 'pointer-events-none',
    isOverlay && 'absolute inset-y-0 right-0 z-40',
    isOverlay && open && 'shadow-popover',
    !dragging.value && !windowResizing.value && 'transition-[width,opacity,border-color] duration-[400ms] ease-[var(--ease)] motion-reduce:transition-none'
  );
}

function FullWidthButton({ fullWidth, onToggle }: { fullWidth: boolean; onToggle: (full: boolean) => void }) {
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
        onClick={() => onToggle(!fullWidth)}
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
  isOverlay: boolean;
  /** Room before the tabs: enough to clear the window buttons when the pane reaches under them. */
  startGap: number;
  onToggleFullWidth: (full: boolean) => void;
  onClosePane?: () => void;
}

function PaneHeader({ id, layout, active, width, open, fullWidth, isOverlay, startGap, onToggleFullWidth, onClosePane }: PaneHeaderProps) {
  const paneId = usePaneId();
  useStripShown(id);

  return (
    <div class="flex h-12 shrink-0 items-center gap-1 border-b pr-3">
      {/* Drag only the empty bits. A no-drag scroll strip lets its scrolled-away tabs punch holes in the middle pane's header. */}
      <div
        class={cn(
          'h-full shrink-0',
          !dragging.value && !windowResizing.value && 'transition-[width] duration-[400ms] ease-[var(--ease)] motion-reduce:transition-none',
          open && 'drag'
        )}
        style={{ width: startGap }}
      />
      <TabStrip
        id={id}
        layout={layout}
        width={width}
        onClose={(tab) => closePaneTab(id, tab, paneId)}
        onCloseOther={(tab) => closeOtherPaneTabs(id, layout, tab, paneId)}
      />
      {id && <OpenMenu id={id} browserTabId={active?.kind === 'browser' ? active.id : undefined} />}
      <div class={cn('h-full min-w-2 flex-1', open && 'drag')} />
      <PaneActions active={active} threadId={id} />
      {!isOverlay || fullWidth ? <FullWidthButton fullWidth={fullWidth} onToggle={onToggleFullWidth} /> : null}
      {onClosePane && (
        <Tip label={copy.app.panelTitle} side="bottom">
          <Button variant="ghost" size="icon" class="no-drag shrink-0" aria-label={copy.app.panel} onClick={onClosePane}>
            <PanelRight size={15} class="text-primary" />
          </Button>
        </Tip>
      )}
    </div>
  );
}

export function RightPane({ open, dark }: { open: boolean; dark: boolean }) {
  const pane = usePaneContext();
  const view = usePaneView();
  const id = usePaneThreadId();
  const paneId = usePaneId();
  const fullWidth = open && isPaneFullWidth(id, paneId);
  const availableWidth = pane ? pane.paneWidth : vw.value;
  const isOverlay = availableWidth < 620 || overlayMode();
  const rawWidth = pane ? pane.rightPaneWidth : paneW.value;
  const maxWidth = isOverlay ? Math.min(PANE.max, Math.max(PANE.min, availableWidth - 48)) : Math.max(PANE.min, Math.min(paneMaxW(), availableWidth - 360));
  // Whole pixels: the native browser view can't sit on a fraction, and rounding it would overlap the border.
  const width = Math.round(fullWidth ? availableWidth : Math.min(rawWidth, maxWidth));
  // The window buttons sit over the top-left pane while the sidebar is closed (or floats). A pane that reaches under them, full
  // width or floating over a narrow chat, starts its tabs after them.
  const isUnderWindowButtons = (!sidebarOpen.value || overlayMode()) && (pane ? pane.isTopLeft : true);
  const startGap = isUnderWindowButtons ? Math.max(12, HEADER_COLLAPSED_PL - (availableWidth - width)) : 12;
  // Two split panes on one chat check its documents once, in the pane that shows what the agent opens.
  useDocSync(!paneId || paneFor(id) === paneId ? id : null);
  const lay = layoutOf(id, paneId);
  const active = lay.open.find((tab) => keyOf(tab) === lay.active) ?? null;
  useReopenTabShortcut(id, usePaneThread(), pane ? pane.isFocused : true);

  const setWidth = (nextWidth: number) => {
    if (pane) {
      pane.setRightPaneWidth(nextWidth);
    } else {
      paneW.value = nextWidth;
    }
  };

  const setFullWidth = (nextFull: boolean) => setPaneFullWidth(id, nextFull, paneId);

  return (
    <div
      data-right-pane
      class={paneClass(open, isOverlay)}
      style={{ width: open ? width : 0, opacity: open ? 1 : 0, borderLeftWidth: open && !fullWidth ? 1 : 0 }}
    >
      {open && !fullWidth && (
        <ResizeHandle
          edge="left"
          onDrag={(clientX) => {
            const containerRight = view.dom.current?.getBoundingClientRect().right ?? vw.value;
            setWidth(clamp(containerRight - clientX, PANE.min, maxWidth));
          }}
          onReset={() => setWidth(PANE.def)}
        />
      )}
      {/* Clip, not hidden: a hidden box can still be scrolled (by scrollIntoView or focus), sliding the native browser view over the border. */}
      <div class="h-full overflow-clip">
        {/* The border takes 1px of the pane's width when split. */}
        <div class="flex h-full flex-col" style={{ width: fullWidth ? '100%' : width - 1 }}>
          <PaneHeader
            id={id}
            layout={lay}
            active={active}
            width={width}
            open={open}
            fullWidth={fullWidth}
            isOverlay={isOverlay}
            startGap={startGap}
            onToggleFullWidth={setFullWidth}
            onClosePane={pane ? () => pane.setRightPaneOpen(false) : undefined}
          />
          <div class="min-h-0 flex-1">
            {active && <TabBody tab={active} threadId={id} open={open} dark={dark} />}
            {!active && id && <EmptyState id={id} />}
          </div>
        </div>
      </div>
    </div>
  );
}
