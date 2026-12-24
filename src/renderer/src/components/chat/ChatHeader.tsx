import { forkThread } from '@/agent';
import { HEADER_COLLAPSED_PL, HEADER_RIGHT_CLEARANCE } from '@/layout';
import { cn } from '@/lib/utils';
import { GitBadge } from './GitBadge';
import { EnvironmentMenu } from './EnvironmentMenu';
import { ChatTitle } from './ChatTitle';
import { ForkOrigin, StatusBadge } from './header-badges';
import { WorkersWaiting } from '../../workers/WorkersSection';
import { ContextMeter, ForkButton } from './composer-parts';
import { copy } from '../../../../themes/active';
import type { TState } from '../../../../shared/transcript';
import type { ThreadRow } from '../../../../shared/ipc';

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
    <div class="ml-auto flex items-center gap-0.5">
      {st.usage && <ContextMeter used={st.usage.input} limit={st.usage.limit} onCompact={onCompact} disabled={isBusy} threadId={id ?? undefined} />}
      {id && st.blocks.length > 0 && <ForkButton disabled={isBusy} onFork={() => forkThread(id)} />}
    </div>
  );
}

/** The chat's title, where it came from, what it is doing, and how full its context is. */
export function ChatHeader({ id, thread, st, hasAssistant, asking, isNewChatView, sidebarOpen, paneOpen, follow, onCompact }: ChatHeaderProps) {
  const title = thread?.title ?? copy.chat.header.newTitle;
  const running = st.status === 'running';
  const codeThreadId = thread?.mode === 'code' ? thread.id : null;
  const chip = statusChip(st, asking, hasAssistant);

  return (
    <header
      class={cn(
        '@container flex h-12 shrink-0 items-center gap-2 border-b transition-[padding,border-color] duration-[400ms] ease-[var(--ease)]',
        'drag',
        isNewChatView ? 'border-transparent' : 'border-border'
      )}
      style={{ paddingLeft: sidebarOpen ? 12 : HEADER_COLLAPSED_PL, paddingRight: paneOpen ? 12 : HEADER_RIGHT_CLEARANCE }}
    >
      <ChatTitle id={id} thread={thread} title={title} />
      {codeThreadId && <GitBadge key={codeThreadId} threadId={codeThreadId} />}
      {codeThreadId && <WorkersWaiting key={`w-${codeThreadId}`} threadId={codeThreadId} />}
      {thread?.parentId && <ForkOrigin parentId={thread.parentId} />}
      {chip && <StatusBadge key={chip} chip={chip} isRunning={running} follow={follow} />}
      <HeaderMeters id={id} st={st} onCompact={onCompact} />
      {codeThreadId && <EnvironmentMenu key={`e-${codeThreadId}`} threadId={codeThreadId} isRunning={running || st.status === 'approval'} />}
    </header>
  );
}
