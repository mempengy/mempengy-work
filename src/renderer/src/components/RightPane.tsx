import { useEffect } from 'preact/hooks';
import { activeId, activeThread } from '@/state';
import { isTabOffered } from '@/chat-slots';
import { clamp, dragging, HEADER_RIGHT_CLEARANCE, PANE, paneMaxW, overlayMode, paneOpen, paneW, vw } from '@/layout';
import { useDocSync } from '@/docs';
import { closeBrowserView } from '@/browser';
import { closeTab, isContribTab, keyOf, layoutOf, reopenTab, type Tab } from '@/tabs';
import { featureTab } from '@/contrib-host/registry';
import { ResizeHandle } from './ui/resize';
import { cn } from '@/lib/utils';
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

function paneClass(open: boolean) {
  const isOverlay = overlayMode();

  return cn(
    'relative shrink-0 border-l bg-card',
    !open && 'pointer-events-none',
    isOverlay && 'fixed inset-y-0 right-0 z-40',
    isOverlay && open && 'shadow-popover',
    !dragging.value && 'transition-[width,opacity,border-color] duration-[400ms] ease-[var(--ease)]'
  );
}

interface PaneHeaderProps {
  id: string | null;
  layout: ReturnType<typeof layoutOf>;
  active: Tab | null;
  width: number;
  open: boolean;
}

function PaneHeader({ id, layout, active, width, open }: PaneHeaderProps) {
  return (
    <div class="flex h-12 shrink-0 items-center gap-1 border-b">
      {/* Drag only the empty bits. A no-drag scroll strip lets its scrolled-away tabs punch holes in the middle pane's header. */}
      <div class={cn('h-full w-3 shrink-0', open && 'drag')} />
      <TabStrip id={id} layout={layout} width={width} onClose={(tab) => closePaneTab(id, tab)} />
      {id && <OpenMenu id={id} browserTabId={active?.kind === 'browser' ? active.id : undefined} />}
      <div class={cn('h-full min-w-2 flex-1', open && 'drag')} />
      <PaneActions active={active} threadId={id} />
      <div class={cn('h-full shrink-0', open && 'drag')} style={{ width: HEADER_RIGHT_CLEARANCE }} />
    </div>
  );
}

export function RightPane({ open, dark }: { open: boolean; dark: boolean }) {
  // Whole pixels: the native browser view can't sit on a fraction, and rounding it would overlap the border.
  const width = Math.round(Math.min(paneW.value, paneMaxW()));
  useDocSync();
  const id = activeId.value;
  const lay = layoutOf(id);
  const active = lay.open.find((tab) => keyOf(tab) === lay.active) ?? null;
  useReopenTabShortcut(id);

  return (
    <div class={paneClass(open)} style={{ width: open ? width : 0, opacity: open ? 1 : 0, borderLeftWidth: open ? 1 : 0 }}>
      {open && (
        <ResizeHandle
          edge="left"
          onDrag={(clientX) => (paneW.value = clamp(vw.value - clientX, PANE.min, paneMaxW()))}
          onReset={() => (paneW.value = PANE.def)}
        />
      )}
      {/* Clip, not hidden: a hidden box can still be scrolled (by scrollIntoView or focus), sliding the native browser view over the border. */}
      <div class="h-full overflow-clip">
        {/* The border takes 1px of the pane's width. */}
        <div class="flex h-full flex-col" style={{ width: width - 1 }}>
          <PaneHeader id={id} layout={lay} active={active} width={width} open={open} />
          <div class="min-h-0 flex-1">
            {active && <TabBody tab={active} threadId={id} open={open} dark={dark} />}
            {!active && id && <EmptyState id={id} />}
          </div>
        </div>
      </div>
    </div>
  );
}
