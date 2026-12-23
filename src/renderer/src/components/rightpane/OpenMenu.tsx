import { Files, GitCompareArrows, Globe, MoreHorizontal, LayoutGrid, MessageSquare, ListTodo, Undo2 } from 'lucide-preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { overlays } from '@/layout';
import { api } from '@/api';
import { clearBrowserPreview, showBrowserPreview } from '@/browser';
import { activeThread } from '@/state';
import { chatSlots, isTabOffered } from '@/chat-slots';
import { runningBackground } from '@/background';
import { keyOf, layoutOf, openTab } from '@/tabs';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu';
import { labelOf, tabMeta } from './tab-labels';
import { menuTabs } from '@/contrib-host/registry';
import { copy } from '../../../../themes/active';

const afterPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Puts a still picture of the page where the native browser view is, and hides the view. */
async function freezeBrowser(tabId: string) {
  const image = await api.browser.screenshot(tabId);
  if (!image) {
    throw new Error(copy.pane.browser.captureFailed);
  }

  const preview = new Image();
  preview.src = `data:image/png;base64,${image}`;
  await preview.decode();
  showBrowserPreview(tabId, image);
  await nextFrame();
  await api.browser.bounds(tabId, null);
}

/** Opening the menu over the browser first swaps the native view for a picture of it. */
function useMenuOverBrowser(browserTabId: string | undefined) {
  const [open, setOpen] = useState(false);
  const pending = useRef(false);
  // Set while the native browser view is hidden for this menu, which lasts until the menu has animated out.
  const held = useRef<{ tabId?: string } | null>(null);
  const clearTimer = useRef<number | undefined>(undefined);
  const release = () => {
    if (!held.current) {
      return;
    }

    const { tabId } = held.current;
    held.current = null;
    overlays.value--;
    // Keep the picture until the native view is back over it, so the slot never flashes empty.
    if (tabId) {
      clearTimer.current = window.setTimeout(() => clearBrowserPreview(tabId), 100);
    }
  };

  useEffect(() => release, []);
  const onOpenChange = (next: boolean) => {
    // Reopened while still animating out: the view is already hidden.
    if (!next || held.current) {
      setOpen(next);

      return;
    }

    if (pending.current) {
      return;
    }

    pending.current = true;
    window.clearTimeout(clearTimer.current);
    const tabId = window.pengy ? browserTabId : undefined;
    void (async () => {
      if (tabId) {
        await freezeBrowser(tabId);
      }

      held.current = { tabId };
      overlays.value++; // hide the native browser view before the HTML menu is rendered
      if (tabId) {
        await afterPaint();
      }

      pending.current = false;
      setOpen(true);
    })().catch(() => {
      pending.current = false;
      if (tabId) {
        clearBrowserPreview(tabId);
      }
    });
  };

  return { open, onOpenChange, release };
}

function JobsItem({ id }: { id: string }) {
  return (
    <MenuItem onSelect={() => openTab(id, { kind: 'jobs' })}>
      <ListTodo size={13} />
      <span class="flex-1">{copy.pane.tabs.jobs}</span>
      {runningBackground(id) > 0 && (
        <Badge variant="solid" shape="count">
          {runningBackground(id)}
        </Badge>
      )}
    </MenuItem>
  );
}

/** The tab of a feature that plugs into the chat, while it is offered. */
function PaneTabItem({ id }: { id: string }) {
  const slot = chatSlots.paneTab;
  if (!slot?.isOffered(activeThread())) {
    return null;
  }

  const tab = { kind: slot.kind };
  const Icon = tabMeta(tab).icon;

  return (
    <MenuItem onSelect={() => openTab(id, tab)}>
      <Icon size={13} />
      <span class="flex-1">{labelOf(tab)}</span>
    </MenuItem>
  );
}

function RecentlyClosed({ id }: { id: string }) {
  const closed = layoutOf(id).closed.filter((tab) => isTabOffered(tab.kind, activeThread()));
  if (closed.length === 0) {
    return null;
  }

  return (
    <>
      <MenuSeparator />
      <MenuLabel>{copy.pane.tabs.recent}</MenuLabel>
      {closed.slice(0, 5).map((tab) => (
        <MenuItem key={keyOf(tab)} onSelect={() => openTab(id, tab)}>
          <Undo2 size={13} class="shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate">{labelOf(tab)}</span>
        </MenuItem>
      ))}
    </>
  );
}

/** The … menu: everything that exists (open or not) and what was closed recently. */
export function OpenMenu({ id, browserTabId }: { id: string; browserTabId?: string }) {
  const { open, onOpenChange, release } = useMenuOverBrowser(browserTabId);

  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon" class="no-drag shrink-0" title={copy.pane.tabs.open}>
          <MoreHorizontal size={14} />
        </Button>
      </MenuTrigger>
      <MenuContent align="end" class="w-72" onExited={release}>
        <MenuLabel>{copy.pane.tabs.openGroup}</MenuLabel>
        <MenuItem onSelect={() => openTab(id, { kind: 'artifacts' })}>
          <LayoutGrid size={13} class="shrink-0 text-muted-foreground" />
          <span class="flex-1">{copy.pane.tabs.artifacts}</span>
        </MenuItem>
        <MenuItem onSelect={() => openTab(id, { kind: 'browser', id: `b_${Math.random().toString(16).slice(2, 8)}` })}>
          <Globe size={13} />
          <span class="flex-1">{copy.pane.tabs.browser}</span>
        </MenuItem>
        <MenuItem onSelect={() => openTab(id, { kind: 'files' })}>
          <Files size={13} />
          <span class="flex-1">{copy.pane.tabs.files}</span>
        </MenuItem>
        {activeThread()?.mode === 'code' && (
          <MenuItem onSelect={() => openTab(id, { kind: 'changes' })}>
            <GitCompareArrows size={13} />
            <span class="flex-1">{copy.pane.tabs.changes}</span>
          </MenuItem>
        )}
        <JobsItem id={id} />
        <MenuItem onSelect={() => openTab(id, { kind: 'sideChats' })}>
          <MessageSquare size={13} />
          <span class="flex-1">{copy.pane.tabs.sideChats}</span>
        </MenuItem>
        <PaneTabItem id={id} />
        {menuTabs().map(({ kind }) => {
          const Icon = tabMeta({ kind }).icon;

          return (
            <MenuItem key={kind} onSelect={() => openTab(id, { kind })}>
              <Icon size={13} />
              <span class="flex-1">{labelOf({ kind })}</span>
            </MenuItem>
          );
        })}
        <RecentlyClosed id={id} />
      </MenuContent>
    </Menu>
  );
}
