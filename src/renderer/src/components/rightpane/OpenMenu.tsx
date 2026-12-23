import { Files, GitCompareArrows, Globe, MoreHorizontal, LayoutGrid, MessageSquare, ListTodo, Undo2 } from 'lucide-preact';
import { activeThread } from '@/state';
import { chatSlots, isTabOffered } from '@/chat-slots';
import { runningBackground } from '@/background';
import { keyOf, layoutOf, openTab } from '@/tabs';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu';
import { labelOf, tabMeta } from './tab-labels';
import { menuTabs } from '@/contrib-host/registry';
import { useMenuOverBrowser } from './use-menu-over-browser';
import { copy } from '../../../../themes/active';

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
