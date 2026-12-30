import { PanelRight, X } from 'lucide-react';
import { forkThread } from '@/agent';
import { headerCollapsedPl } from '@/layout';
import { usePaneContext } from '@/pane-context';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { GitBadge } from './GitBadge';
import { EnvironmentMenu } from './EnvironmentMenu';
import { ChatTitle } from './ChatTitle';
import { ForkOrigin, StatusBadge } from './header-badges';
import { chatSlots } from '../../chat-slots';
import { ContextMeter, ForkButton } from './composer-parts';
import { copy } from '@mempengy/themes/active';
import type { TState } from '@mempengy/shared/transcript';
import type { ThreadRow } from '@mempengy/shared/ipc';

interface ChatHeaderProps {
  /** Null on the new-chat page. */
  id: string | null;
  thread: ThreadRow | undefined;
  st: TState;
  hasAssistant: boolean;
  asking: boolean;
  isNewChatView: boolean;
  sidebarOpen: boolean;
  paneOpen: boolean;
  /**
   * The header moves the window when dragged. Not while a right pane lies over it: the desktop app finds drag areas whatever is
   * drawn on top, so the right pane's tabs over it would move the window instead of taking the click.
   */
  canDragWindow: boolean;
  /** Scrolls to the newest message, where a request waits. */
  follow: () => void;
  onCompact: () => void;
}

/** The status chip beside the title, or null when the chat is idle. */
function statusChip(st: TState, isAsking: boolean, hasAssistant: boolean) {
  if (st.status === 'approval') {
    return isAsking ? 'asking' : 'approval';
  }

  if (st.status === 'stopped' || st.status === 'error') {
    return st.status;
  }

  if (st.status !== 'running') {
    return null;
  }

  if (st.compacting) {
    return 'summarizing';
  }

  return hasAssistant ? 'working' : 'thinking';
}

/** How full the context is, and the fork button. */
function HeaderMeters({ id, st, onCompact }: { id: string | null; st: TState; onCompact: () => void }) {
  const isBusy = st.status === 'running' || st.status === 'approval';

  return (
    <div className="ml-auto flex items-center gap-0.5">
      {st.usage && <ContextMeter used={st.usage.input} limit={st.usage.limit} onCompact={onCompact} disabled={isBusy} threadId={id ?? undefined} />}
      {id && st.blocks.length > 0 && <ForkButton disabled={isBusy} onFork={() => forkThread(id)} />}
    </div>
  );
}

/** The chat's title, where it came from, what it is doing, and how full its context is. */
export function ChatHeader({ id, thread, st, hasAssistant, asking, isNewChatView, sidebarOpen, paneOpen, canDragWindow, follow, onCompact }: ChatHeaderProps) {
  const pane = usePaneContext();
  const title = thread?.title ?? copy.chat.header.newTitle;
  const running = st.status === 'running';
  const codeThreadId = thread?.mode === 'code' ? thread.id : null;
  const chip = statusChip(st, asking, hasAssistant);
  const needsTrafficLightPad = !sidebarOpen && (pane ? pane.isTopLeft : true);

  return (
    <header
      className={cn(
        '@container flex h-12 shrink-0 items-center gap-2 border-b pr-3 transition-[padding,border-color] duration-[400ms] ease-[var(--ease)]',
        canDragWindow && 'drag',
        isNewChatView ? 'border-transparent' : 'border-border'
      )}
      style={{ paddingLeft: needsTrafficLightPad ? headerCollapsedPl() : 12 }}
    >
      <ChatTitle id={id} thread={thread} title={title} />
      {codeThreadId && <GitBadge key={codeThreadId} threadId={codeThreadId} />}
      {codeThreadId && chatSlots.HeaderBadge && <chatSlots.HeaderBadge key={`w-${codeThreadId}`} threadId={codeThreadId} />}
      {thread?.parentId && <ForkOrigin parentId={thread.parentId} />}
      {chip && <StatusBadge key={chip} chip={chip} isRunning={running} follow={follow} />}
      <HeaderMeters id={id} st={st} onCompact={onCompact} />
      {codeThreadId && <EnvironmentMenu key={`e-${codeThreadId}`} threadId={codeThreadId} isRunning={running || st.status === 'approval'} />}
      {pane && (
        <div className="no-drag flex shrink-0 items-center gap-0.5">
          {id !== null && (
            <Tip label={copy.app.panelTitle}>
              <Button variant="ghost" size="icon" aria-label={copy.app.panel} onClick={() => pane.setRightPaneOpen(!pane.rightPaneOpen)}>
                <PanelRight size={15} className={cn('transition-colors', paneOpen && 'text-primary')} />
              </Button>
            </Tip>
          )}
          {pane.paneCount > 1 && (
            <Tip label={copy.chat.header.closePane}>
              <Button variant="ghost" size="icon" aria-label={copy.chat.header.closePane} onClick={pane.closePane}>
                <X size={14} />
              </Button>
            </Tip>
          )}
        </div>
      )}
    </header>
  );
}
