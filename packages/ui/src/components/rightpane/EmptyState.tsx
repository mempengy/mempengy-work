import { Files, GitCompareArrows, LayoutGrid, MessageSquare, ListTodo, Undo2 } from 'lucide-react';

import { chatSlots, isTabOffered } from '@/chat-slots';
import { runningBackground } from '@/background';
import { keyOf, layoutOf, openTab, type ContribTab } from '@/tabs';
import { labelOf, tabMeta } from './tab-labels';
import { menuTabs } from '@/contrib-host/registry';
import { Badge } from '../ui/badge';
import { copy } from '@mempengy/themes/active';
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
    <div className="enter-soft flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
      <div className="no-scrollbar max-h-full w-64 overflow-y-auto rounded-lg text-left">
        <div className={head}>{copy.common.open}</div>
        <button className={row} onClick={() => openTab(id, { kind: 'artifacts' })}>
          <LayoutGrid size={14} className="shrink-0" />
          <span className="flex-1">{copy.pane.tabs.artifacts}</span>
        </button>
        <button className={row} onClick={() => openTab(id, { kind: 'files' })}>
          <Files size={14} className="shrink-0" />
          <span className="flex-1">{copy.pane.tabs.files}</span>
        </button>
        {thread?.mode === 'code' && (
          <button className={row} onClick={() => openTab(id, { kind: 'changes' })}>
            <GitCompareArrows size={14} className="shrink-0" />
            <span className="flex-1">{copy.pane.tabs.changes}</span>
          </button>
        )}
        <button className={row} onClick={() => openTab(id, { kind: 'jobs' })}>
          <ListTodo size={14} className="shrink-0" />
          <span className="flex-1">{copy.pane.tabs.jobs}</span>
          {runningBackground(id) > 0 && (
            <Badge variant="solid" shape="count">
              {runningBackground(id)}
            </Badge>
          )}
        </button>
        <button className={row} onClick={() => openTab(id, { kind: 'sideChats' })}>
          <MessageSquare size={14} className="shrink-0" />
          <span className="flex-1">{copy.pane.tabs.sideChats}</span>
        </button>
        {featureTabs.map(({ kind, create }: { kind: ContribTab['kind']; create?: (threadId: string) => ContribTab }) => {
          const Icon = tabMeta({ kind }, id).icon;

          return (
            <button key={kind} className={row} onClick={() => openTab(id, create?.(id) ?? { kind })}>
              <Icon size={14} className="shrink-0" />
              <span className="flex-1">{labelOf({ kind }, id)}</span>
            </button>
          );
        })}
        {closed.length > 0 && (
          <>
            <div className={head}>{copy.pane.tabs.recent}</div>
            {closed.slice(0, 5).map((tab) => (
              <button key={keyOf(tab)} className={row} title={labelOf(tab, id)} onClick={() => openTab(id, tab)}>
                <Undo2 size={14} className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{labelOf(tab, id)}</span>
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
