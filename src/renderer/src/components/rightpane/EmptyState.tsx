import { Files, GitCompareArrows, Globe, LayoutGrid, MessageSquare, ListTodo, Undo2 } from 'lucide-preact';

import { chatSlots, isTabOffered } from '@/chat-slots';
import { runningBackground } from '@/background';
import { keyOf, layoutOf, openTab } from '@/tabs';
import { labelOf, tabMeta } from './tab-labels';
import { menuTabs } from '@/contrib-host/registry';
import { Badge } from '../ui/badge';
import { copy } from '../../../../themes/active';
import { usePaneId, usePaneMode, usePaneThread } from '@/pane-context';

/** The empty pane: the tabs you can open, mirroring the … menu. */
export function EmptyState({ id }: { id: string }) {
  const thread = usePaneThread();
  const closed = layoutOf(id, usePaneId()).closed.filter((tab) => isTabOffered(tab.kind, thread));
  // The tab of a feature that plugs into the chat, then those from `contrib/`.
  const mode = usePaneMode();
  const featureTabs = [...(chatSlots.paneTab?.isOffered(thread, mode) ? [{ kind: chatSlots.paneTab.kind }] : []), ...menuTabs()];
  const row =
    'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground';
  const head = 'px-2.5 pb-1 pt-2 text-[11px] font-medium text-muted-foreground';

  return (
    <div class="enter-soft flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
      <div class="no-scrollbar max-h-full w-64 overflow-y-auto rounded-lg text-left">
        <div class={head}>{copy.common.open}</div>
        <button class={row} onClick={() => openTab(id, { kind: 'artifacts' })}>
          <LayoutGrid size={14} class="shrink-0" />
          <span class="flex-1">{copy.pane.tabs.artifacts}</span>
        </button>
        <button class={row} onClick={() => openTab(id, { kind: 'browser', id: `b_${Math.random().toString(16).slice(2, 8)}` })}>
          <Globe size={14} class="shrink-0" />
          <span class="flex-1">{copy.pane.tabs.browser}</span>
        </button>
        <button class={row} onClick={() => openTab(id, { kind: 'files' })}>
          <Files size={14} class="shrink-0" />
          <span class="flex-1">{copy.pane.tabs.files}</span>
        </button>
        {thread?.mode === 'code' && (
          <button class={row} onClick={() => openTab(id, { kind: 'changes' })}>
            <GitCompareArrows size={14} class="shrink-0" />
            <span class="flex-1">{copy.pane.tabs.changes}</span>
          </button>
        )}
        <button class={row} onClick={() => openTab(id, { kind: 'jobs' })}>
          <ListTodo size={14} class="shrink-0" />
          <span class="flex-1">{copy.pane.tabs.jobs}</span>
          {runningBackground(id) > 0 && (
            <Badge variant="solid" shape="count">
              {runningBackground(id)}
            </Badge>
          )}
        </button>
        <button class={row} onClick={() => openTab(id, { kind: 'sideChats' })}>
          <MessageSquare size={14} class="shrink-0" />
          <span class="flex-1">{copy.pane.tabs.sideChats}</span>
        </button>
        {featureTabs.map(({ kind }) => {
          const Icon = tabMeta({ kind }, id).icon;

          return (
            <button key={kind} class={row} onClick={() => openTab(id, { kind })}>
              <Icon size={14} class="shrink-0" />
              <span class="flex-1">{labelOf({ kind }, id)}</span>
            </button>
          );
        })}
        {closed.length > 0 && (
          <>
            <div class={head}>{copy.pane.tabs.recent}</div>
            {closed.slice(0, 5).map((tab) => (
              <button key={keyOf(tab)} class={row} title={labelOf(tab, id)} onClick={() => openTab(id, tab)}>
                <Undo2 size={14} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{labelOf(tab, id)}</span>
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
