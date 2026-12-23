import { Square } from 'lucide-preact';
import type { RefObject } from 'preact';
import { isFeatureLive } from '@/chat-slots';
import { draftLabel } from '@/tool-drafts';
import { isGroupable } from '@/groups';
import { workingTabs } from '@/browser';
import { computerSession } from '@/state/computer';
import { shouldShowInitialThinking, thinkingStartedAt, pendingApproval, type Block, type TState } from '../../../../shared/transcript';
import { Caret } from '../ui/motion';
import { Blocks } from './Blocks';
import { ComputerCard } from './ComputerCard';
import { BrowserCard } from './BrowserCard';
import { PlanCard } from './PlanCard';
import { Calm } from './enter';
import { ThinkingRow } from './ThinkingRow';
import { copy } from '../../../../themes/active';

function WorkingRow({ id, st }: { id: string | null; st: TState }) {
  const isRunning = st.status === 'running';
  const thinking = shouldShowInitialThinking(st);
  const writing = draftLabel(id);
  // When the last block is a thought or tool call, its activity row is live and shows the draft itself; a second row would repeat it.
  const lastBlock = st.blocks[st.blocks.length - 1];
  const groupLive = !!lastBlock && isGroupable(lastBlock);
  // A feature that runs in the chat shows who is working itself.
  if (!(thinking || (isRunning && writing && !groupLive)) || isFeatureLive()) {
    return null;
  }

  return (
    <ThinkingRow
      label={st.compacting ? copy.chat.status.summarizing : (writing ?? copy.chat.status.working)}
      startedAt={writing && !thinking ? undefined : thinkingStartedAt(st)}
    />
  );
}

interface TranscriptProps {
  id: string | null;
  st: TState;
  scroller: RefObject<HTMLDivElement | null>;
  /** Blocks up to this sequence number show without animating; see Calm. */
  calmSeq: number;
  onRewind: (idx: number) => void;
  onFork: (idx: number, text: string) => void;
}

/** The to-do list of the run under way, which is drawn under the messages so it stays in view. */
function findLiveTodos(st: TState) {
  const isUnderWay = st.status === 'running' || st.status === 'approval';

  return isUnderWay ? st.blocks.find((block): block is Extract<Block, { kind: 'plan' }> => block.kind === 'plan' && !!block.isCurrent) : undefined;
}

/** Folded while something below it wants the room: a live window or tab, or a card waiting on the user. */
function LiveTodos({ id, st, todos }: { id: string | null; st: TState; todos: Extract<Block, { kind: 'plan' }> }) {
  const hasLiveCard = !!id && ((computerSession.value?.threadId === id && !!computerSession.value.window) || !!workingTabs.value[id]);

  return <PlanCard b={todos} live stopped={false} isCompact={hasLiveCard || st.status === 'approval'} />;
}

/** The scrolling list of messages, with what the run is doing under them. */
export function Transcript({ id, st, scroller, calmSeq, onRewind, onFork }: TranscriptProps) {
  const isRunning = st.status === 'running';
  const liveTodos = findLiveTodos(st);

  return (
    <div ref={scroller} class="scroll-y flex-1">
      <Calm.Provider value={isRunning ? calmSeq : Infinity}>
        <div key={id} class="mx-auto flex max-w-3xl flex-col gap-3 px-6 pt-6 pb-[10vh]">
          <Blocks
            st={st}
            status={st.status}
            actionsFor={id ?? undefined}
            onRewind={id ? onRewind : undefined}
            onFork={id ? onFork : undefined}
            scrollRef={scroller}
            omitId={liveTodos?.id}
          />
          {st.status === 'stopped' && (
            <div class="flex items-center gap-2 text-xs text-muted-foreground">
              <Square size={10} fill="currentColor" />
              {copy.chat.status.stopped}
            </div>
          )}
          <WorkingRow id={id} st={st} />
          {st.status === 'approval' && pendingApproval(st) && (
            <p class="flex items-center gap-1 text-muted-foreground">
              {copy.chat.status.waiting}
              <Caret />
            </p>
          )}
          {liveTodos && <LiveTodos id={id} st={st} todos={liveTodos} />}
          {/* Last, so that messages and thinking lines appear above it. */}
          <ComputerCard threadId={id} blocks={st.blocks} />
          <BrowserCard threadId={id} blocks={st.blocks} />
        </div>
      </Calm.Provider>
    </div>
  );
}
