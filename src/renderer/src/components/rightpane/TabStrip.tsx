import { X } from 'lucide-preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { stateOf } from '@/agent';
import { docsOf } from '@/docs';
import { activateTab, keyOf, type layoutOf, type Tab } from '@/tabs';
import { isFileEdit } from '@/tool-kinds';
import { cn } from '@/lib/utils';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu';
import { labelOf, tabBusy } from './tab-labels';
import { TabChip, type TabDrag } from './TabChip';
import { TabListMenu } from './TabListMenu';
import { useMenuOverBrowser } from './use-menu-over-browser';
import { useTabOverflow } from './use-tab-overflow';
import { useEdgeFade } from '@/components/ui/use-edge-fade';
import { copy } from '../../../../themes/active';

type Layout = ReturnType<typeof layoutOf>;

/** Where the highlight behind the active tab sits. It moves with the tabs, their names and the pane's width. */
function useTabIndicator(threadId: string | null, layout: Layout, width: number) {
  const strip = useRef<HTMLDivElement>(null);
  const [ind, setInd] = useState({ x: 0, w: 0, ready: false });
  const tabLabels = layout.open.map((tab) => labelOf(tab, threadId)).join('\0');
  const docs = docsOf(threadId);

  useLayoutEffect(() => {
    const el = strip.current?.querySelector<HTMLElement>(`[data-key="${layout.active}"]`);
    if (!el) {
      return void setInd((i) => ({ ...i, w: 0 }));
    }

    const measure = () => setInd({ x: el.offsetLeft, w: el.offsetWidth, ready: true });
    measure();
    // A tab also changes size on its own, as while it is being renamed.
    const resized = new ResizeObserver(measure);
    resized.observe(el);

    return () => resized.disconnect();
    // oxlint-disable-next-line react/exhaustive-deps -- the joined key and the doc list are what move the indicator
  }, [layout.active, layout.open.length, layout.open.map(keyOf).join('\0'), tabLabels, docs, width]);

  // Only smooth-scroll when the active tab or tab count changes, not on every resize tick.
  useLayoutEffect(() => {
    const el = strip.current?.querySelector<HTMLElement>(`[data-key="${layout.active}"]`);
    el?.scrollIntoView?.({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
  }, [layout.active, layout.open.length]);

  return { strip, ind };
}

/** Whether the agent is actively using what a tab shows. */
function useTabBusy(threadId: string | null) {
  const blocks = stateOf(threadId).blocks;
  const runningTools = useMemo(() => blocks.filter((block) => block.kind === 'tool' && block.state === 'running') as { name: string }[], [blocks]);
  const toolRunning = (prefix: string) => runningTools.some((tool) => tool.name.startsWith(prefix));
  const fileToolRunning = () => runningTools.some((tool) => tool.name === 'read_file' || isFileEdit(tool.name));

  return (tab: Tab) => tabBusy(tab, { threadId, toolRunning, fileToolRunning });
}

interface TabStripProps {
  id: string | null;
  layout: Layout;
  width: number;
  onClose: (tab: Tab) => void;
  onCloseOther: (tab: Tab) => void;
}

export function TabStrip({ id, layout, width, onClose, onCloseOther }: TabStripProps) {
  /** The tab whose title is being edited in place. */
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drag, setDrag] = useState<TabDrag>({ key: '', over: undefined });
  const [ctx, setCtx] = useState<{ tab: Tab; x: number; y: number } | null>(null);
  const isBusy = useTabBusy(id);
  const { strip, ind } = useTabIndicator(id, layout, width);
  const { hasMoreBefore, hasMoreAfter, measure } = useEdgeFade(strip);
  const listButton = useRef<HTMLDivElement>(null);
  const isOverflowing = useTabOverflow(strip, listButton);
  const activeTab = layout.open.find((tab) => keyOf(tab) === layout.active);
  const ctxMenu = useMenuOverBrowser(activeTab?.kind === 'browser' ? activeTab.id : undefined);

  const openContextMenu = (tab: Tab, e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCtx({ tab, x: e.clientX, y: e.clientY });
    ctxMenu.onOpenChange(true);
  };

  const pickTab = (key: string) => {
    if (id) {
      activateTab(id, key);
    }

    // The active tab can be scrolled away, and picking it changes nothing that would scroll it back.
    strip.current?.querySelector<HTMLElement>(`[data-key="${key}"]`)?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
  };

  return (
    <>
      {isOverflowing && (
        <div ref={listButton} class="flex shrink-0">
          <TabListMenu
            threadId={id}
            tabs={layout.open}
            activeKey={layout.active}
            isBusy={isBusy}
            onPick={pickTab}
            browserTabId={activeTab?.kind === 'browser' ? activeTab.id : undefined}
          />
        </div>
      )}
      {/* The scroll padding keeps the tab scrolled into view clear of the fade. */}
      <div
        ref={strip}
        role="tablist"
        class={cn(
          'no-scrollbar edge-fade relative flex min-w-0 scroll-px-6 items-center gap-1 overflow-x-auto',
          hasMoreBefore && 'edge-fade-start',
          hasMoreAfter && 'edge-fade-end'
        )}
        onScroll={measure}
        // The highlight can widen what there is to scroll while it slides.
        onTransitionEnd={measure}
      >
        <div
          class={cn('absolute left-0 top-0 h-8 rounded-md bg-accent', ind.ready ? 'transition-[transform,width] duration-300 ease-[var(--ease)]' : '')}
          style={{ width: ind.w, transform: `translateX(${ind.x}px)` }}
        />
        {layout.open.map((tab, i) => {
          const tabKey = keyOf(tab);

          return (
            <TabChip
              key={tabKey}
              id={id}
              tab={tab}
              following={layout.open[i + 1]}
              isActive={tabKey === layout.active}
              isRenaming={renaming === tabKey}
              isBusy={isBusy(tab)}
              drag={drag}
              onDrag={setDrag}
              onRename={setRenaming}
              onClose={onClose}
              onContextMenu={openContextMenu}
            />
          );
        })}
      </div>
      {ctx && (
        <Menu open={ctxMenu.open} onOpenChange={ctxMenu.onOpenChange}>
          <MenuTrigger asChild>
            <span aria-hidden class="pointer-events-none fixed size-0" style={{ left: ctx.x, top: ctx.y }} />
          </MenuTrigger>
          <MenuContent
            align="start"
            class="min-w-44"
            onExited={() => {
              ctxMenu.release();
              setCtx(null);
            }}
          >
            <MenuItem onSelect={() => onClose(ctx.tab)}>
              <X size={13} class="shrink-0 text-muted-foreground" />
              <span>{copy.pane.closeTab}</span>
            </MenuItem>
            <MenuItem disabled={layout.open.length <= 1} onSelect={() => onCloseOther(ctx.tab)}>
              <span class="w-[13px] shrink-0" />
              <span>{copy.pane.closeOtherTabs}</span>
            </MenuItem>
          </MenuContent>
        </Menu>
      )}
    </>
  );
}
