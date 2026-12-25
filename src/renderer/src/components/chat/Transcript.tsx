import { Square } from 'lucide-preact';
import type { ComponentChildren, RefObject } from 'preact';
import { useMemo } from 'preact/hooks';
import { chatSlots, isFeatureLive } from '@/chat-slots';
import { workingTabs } from '@/browser';
import type { TState } from '../../../../shared/transcript';
import { Blocks } from './Blocks';
import { BrowserCard } from './BrowserCard';
import { PlanCard } from './PlanCard';
import { Calm } from './enter';
import { splitTranscript, type TodoBlock } from './split-transcript';
import { TailRow } from './TailRow';
import { quietCommentTurns } from './comment-turns';
import { copy } from '../../../../themes/active';

interface TranscriptProps {
  id: string | null;
  st: TState;
  scroller: RefObject<HTMLDivElement | null>;
  /** Blocks up to this sequence number show without animating; see Calm. */
  calmSeq: number;
  onRewind: (idx: number) => void;
  onFork: (idx: number, text: string) => void;
  /** Stays at the top of the view, with the messages scrolling behind it. */
  header?: ComponentChildren;
}

/** Folded while something below it wants the room: a live window or tab, or a card waiting on the user. */
function LiveTodos({ id, st, todos }: { id: string | null; st: TState; todos: TodoBlock }) {
  const hasLiveCard = !!id && (!!chatSlots.holdsRoom?.(id) || !!workingTabs.value[id]);

  return <PlanCard b={todos} live stopped={false} isCompact={hasLiveCard || st.status === 'approval'} />;
}

/** The scrolling list of messages, with what the run is doing under them. */
export function Transcript({ id, st, scroller, calmSeq, onRewind, onFork, header }: TranscriptProps) {
  const isRunning = st.status === 'running';
  const hasOwnStatus = isFeatureLive(id);
  const { history, todos, tail } = useMemo(() => {
    const { blocks, isAnsweringComment } = quietCommentTurns(st.blocks);

    // The row for the comment says the agent is at work.
    return splitTranscript(blocks, st.status, hasOwnStatus || isAnsweringComment);
  }, [st.blocks, st.status, hasOwnStatus]);
  const historyState = useMemo(() => ({ ...st, blocks: history }), [st, history]);

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      {/* Above the scrolling part, not in it, so it reaches the edge over the scrollbar and nothing scrolls under it. */}
      <div class="shrink-0">{header}</div>
      <div ref={scroller} class="scroll-y min-h-0 flex-1">
        <Calm.Provider value={isRunning ? calmSeq : Infinity}>
          <div key={id} class="mx-auto flex max-w-3xl flex-col gap-3 px-6 pt-6 pb-[10vh]">
            <Blocks
              st={historyState}
              status={st.status}
              actionsFor={id ?? undefined}
              onRewind={id ? onRewind : undefined}
              onFork={id ? onFork : undefined}
              scrollRef={scroller}
            />
            {st.status === 'stopped' && (
              <div class="flex items-center gap-2 text-xs text-muted-foreground">
                <Square size={10} fill="currentColor" />
                {copy.chat.status.stopped}
              </div>
            )}
            {todos && <LiveTodos id={id} st={st} todos={todos} />}
            {chatSlots.TranscriptTail && <chatSlots.TranscriptTail threadId={id} blocks={st.blocks} />}
            <BrowserCard threadId={id} blocks={st.blocks} />
            <TailRow tail={tail} id={id} st={st} />
          </div>
        </Calm.Provider>
      </div>
    </div>
  );
}
