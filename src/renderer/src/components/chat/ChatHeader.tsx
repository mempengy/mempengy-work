import { GitFork, Pencil } from 'lucide-preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { forkThread } from '@/agent';
import { renameThread, selectThread, threads } from '@/state';
import { HEADER_COLLAPSED_PL, HEADER_RIGHT_CLEARANCE } from '@/layout';
import { cn } from '@/lib/utils';
import { Badge } from '../ui/badge';
import { Tip } from '../ui/tooltip';
import { GitBadge } from './GitBadge';
import { WorkersWaiting } from '../../workers/WorkersSection';
import { CHIP, ContextMeter, ForkButton } from './composer-parts';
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
  sidebarOpen: boolean;
  paneOpen: boolean;
  /** Scrolls to the newest message, where a request waits. */
  follow: () => void;
  onCompact: () => void;
}

/** The chat's title, where it came from, what it is doing, and how full its context is. */
export function ChatHeader({ id, thread, st, hasAssistant, asking, sidebarOpen, paneOpen, follow, onCompact }: ChatHeaderProps) {
  const parentThread = thread?.parentId ? threads.value.find((t) => t.id === thread.parentId) : undefined;
  const title = thread?.title ?? copy.chat.header.newTitle;
  // The title fades only when it changes within the same chat (a written title replaces the first one), not when switching chats.
  const lastTitle = useRef({ id, title });
  const titleChanged = lastTitle.current.id === id && lastTitle.current.title !== title;
  lastTitle.current = { id, title };
  const [renamingTitle, setRenamingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(title);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleRenameDone = useRef(false);
  useEffect(() => {
    setRenamingTitle(false);
  }, [id]);
  useEffect(() => {
    if (!renamingTitle) {
      return;
    }

    titleRenameDone.current = false;
    setTitleDraft(title);
    titleInputRef.current?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (titleInputRef.current && !titleInputRef.current.contains(e.target as Node)) {
        commitTitleRename(titleInputRef.current.value);
      }
    };

    addEventListener('pointerdown', onPointerDown, true);

    return () => removeEventListener('pointerdown', onPointerDown, true);
  }, [renamingTitle]);
  const commitTitleRename = (value: string) => {
    if (titleRenameDone.current) {
      return;
    }

    titleRenameDone.current = true;
    setRenamingTitle(false);
    if (thread) {
      void renameThread(thread.id, value);
    }
  };

  const cancelTitleRename = () => {
    if (titleRenameDone.current) {
      return;
    }

    titleRenameDone.current = true;
    setRenamingTitle(false);
  };

  const running = st.status === 'running';
  const blocked = st.status === 'approval';
  const empty = st.blocks.length === 0;
  const chip =
    st.status === 'approval'
      ? asking
        ? 'asking'
        : 'approval'
      : st.status === 'stopped'
        ? 'stopped'
        : st.status === 'error'
          ? 'error'
          : running
            ? st.compacting
              ? 'summarizing'
              : hasAssistant
                ? 'working'
                : 'thinking'
            : null;

  return (
    <header
      class={cn(
        '@container flex h-12 shrink-0 items-center gap-2 border-b transition-[padding,border-color] duration-[400ms] ease-[var(--ease)]',
        'drag',
        empty ? 'border-transparent' : 'border-border'
      )}
      style={{ paddingLeft: sidebarOpen ? 12 : HEADER_COLLAPSED_PL, paddingRight: paneOpen ? 12 : HEADER_RIGHT_CLEARANCE }}
    >
      {renamingTitle && thread ? (
        <span class="no-drag -mx-1.5 inline-grid h-7 min-w-[88px] items-center rounded-md bg-accent/50 text-[14px] leading-7 font-medium">
          <span aria-hidden class="invisible col-start-1 row-start-1 truncate whitespace-pre px-1.5">
            {titleDraft || ' '}
          </span>
          <input
            ref={titleInputRef}
            value={titleDraft}
            onInput={(e) => setTitleDraft((e.currentTarget as HTMLInputElement).value)}
            class="col-start-1 row-start-1 h-7 w-full min-w-0 bg-transparent px-1.5 text-[14px] leading-7 font-medium caret-primary outline-none"
            maxLength={120}
            aria-label={copy.chat.header.titleLabel}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitTitleRename((e.currentTarget as HTMLInputElement).value);
              }

              if (e.key === 'Escape') {
                e.preventDefault();
                cancelTitleRename();
              }
            }}
            onBlur={(e) => commitTitleRename((e.currentTarget as HTMLInputElement).value)}
          />
        </span>
      ) : (
        <>
          <span key={title} class={cn('min-w-[88px] truncate font-medium', titleChanged && 'enter-soft')}>
            {title}
          </span>
          {thread && (
            <button
              type="button"
              title={copy.chat.header.rename}
              aria-label={copy.chat.header.rename}
              onClick={() => {
                setTitleDraft(title);

                return setRenamingTitle(true);
              }}
              class="no-drag -ml-1 grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
            >
              <Pencil size={12} />
            </button>
          )}
        </>
      )}
      {thread?.mode === 'code' && thread.id && <GitBadge key={thread.id} threadId={thread.id} />}
      {thread?.mode === 'code' && thread.id && <WorkersWaiting key={`w-${thread.id}`} threadId={thread.id} />}
      {thread?.parentId &&
        (parentThread ? (
          <Tip label={copy.chat.header.openParent(parentThread.title)}>
            <button
              type="button"
              onClick={() => void selectThread(parentThread.id)}
              class="no-drag flex h-6 max-w-44 min-w-0 shrink items-center gap-1 rounded-full border border-border/60 bg-muted/80 px-2.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <GitFork size={10} class="shrink-0" />
              <span class="truncate">{copy.chat.header.from(parentThread.title)}</span>
            </button>
          </Tip>
        ) : (
          <Badge shape="pill" class="h-6 gap-1">
            <GitFork size={10} class="shrink-0" />
            <span>{copy.chat.header.forked}</span>
          </Badge>
        ))}
      {chip && (
        <Badge
          key={chip}
          role={chip === 'approval' || chip === 'asking' ? 'button' : undefined}
          title={chip === 'approval' || chip === 'asking' ? copy.chat.list.jumpToRequest : undefined}
          onClick={chip === 'approval' || chip === 'asking' ? () => follow() : undefined}
          variant={CHIP[chip][1]}
          shape="pill"
          class={cn(
            running && 'enter-soft',
            (chip === 'approval' || chip === 'asking') && 'no-drag',
            'h-6 gap-1.5 whitespace-nowrap px-2.5',
            (chip === 'approval' || chip === 'asking') && 'cursor-pointer hover:brightness-95'
          )}
        >
          {(chip === 'working' || chip === 'thinking' || chip === 'summarizing' || chip === 'approval' || chip === 'asking') && (
            <span class="size-1.5 animate-pulse rounded-full bg-current" />
          )}
          {CHIP[chip][0]}
        </Badge>
      )}
      <div class="ml-auto flex items-center gap-0.5">
        {st.usage && <ContextMeter used={st.usage.input} limit={st.usage.limit} onCompact={onCompact} disabled={running || blocked} />}
        {id && st.blocks.length > 0 && <ForkButton disabled={running || blocked} onFork={() => forkThread(id)} />}
      </div>
    </header>
  );
}
