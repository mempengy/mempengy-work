import type { ComponentChildren } from 'preact';
import { useMemo, useRef, useState } from 'preact/hooks';
import { stateOf } from '@/agent';
import { activeId, draftText, setDraftText, threads } from '@/state';
import type { Block, TState } from '../../../shared/transcript';
import type { ThreadRow } from '../../../shared/ipc';
import { cn } from '@/lib/utils';
import { useStickToBottom } from './ui/motion';
import { api } from '@/api';
import { QuoteOnSelect } from './chat/QuoteOnSelect';
import { AskPanel } from './chat/ask-panel';
import { RewindDialog } from './chat/RewindDialog';
import { HuddleRoster } from '../huddle/components/HuddleRoster';
import { openTrace } from '../huddle/components/huddle-messages';
import { huddle, huddleDialog } from '../huddle/state';
import { ReplyingLine } from '../huddle/components/ReplyingLine';
import { HuddleDialog } from '../huddle/components/HuddleDialog';
import { ChatHeader } from './chat/ChatHeader';
import { Composer } from './chat/Composer';
import { EmptyChat } from './chat/EmptyChat';
import { JumpToLatest } from './chat/JumpToLatest';
import { Transcript } from './chat/Transcript';
import { focusFitted, useCalmSeq, useComposerFocus, useHistoryActions, useStopOnEscape } from './chat/chat-hooks';

type AskBlock = Extract<Block, { kind: 'ask' }>;

/** Whether anything answered yet, and the question still waiting for the user. */
function scanBlocks(blocks: TState['blocks']) {
  let assistant = false;
  let ask: AskBlock | undefined;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (!assistant && block.kind !== 'user') {
      assistant = true;
    }

    if (!ask && block.kind === 'ask' && block.status === 'pending') {
      ask = block;
    }

    if (assistant && ask) {
      break;
    }
  }

  return { hasAssistant: assistant, pendingAsk: ask };
}

/** The new-chat page keeps its draft in the window state; an open chat keeps it here. */
function useDraft(id: string | null) {
  const [threadDraft, setThreadDraft] = useState('');
  const draft = id === null ? draftText.value : threadDraft;
  const setDraft = (value: string) => (id === null ? setDraftText(value) : setThreadDraft(value));

  /** The main process answered: a message it took is no longer a draft, unless the user has typed on. One it did not take stays, also in a chat just made for it. */
  const settleDraft = (submitted: string, wasTaken: boolean) => {
    if (wasTaken) {
      setThreadDraft((current) => (current === submitted ? '' : current));
    } else if (id === null && activeId.value !== null) {
      setThreadDraft(submitted);
    }
  };

  return { draft, setDraft, setThreadDraft, settleDraft };
}

/** The faces of a running huddle, under the header. */
function HuddleStrip({ thread, isRunning }: { thread: ThreadRow | undefined; isRunning: boolean }) {
  const roster = huddle.value;
  if (!roster || roster.status === 'ended' || !thread) {
    return null;
  }

  return (
    <HuddleRoster
      threadId={thread.id}
      info={roster}
      working={isRunning && roster.status !== 'paused'}
      onOpenMember={(member) => openTrace(member.threadId, member.name)}
    />
  );
}

interface ChatFooterProps {
  atBottom: boolean;
  follow: () => void;
  pendingAsk: AskBlock | undefined;
  children: ComponentChildren;
}

/** The composer under the messages, with the pending question above it. */
function ChatFooter({ atBottom, follow, pendingAsk, children }: ChatFooterProps) {
  return (
    <div class="relative shrink-0 px-6 pb-5 pt-1">
      <div class="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-gradient-to-t from-background to-transparent" />
      <JumpToLatest atBottom={atBottom} onJump={follow} />
      {pendingAsk && <AskPanel key={pendingAsk.callId} b={pendingAsk} />}
      <ReplyingLine />
      <div class={cn(pendingAsk && 'opacity-60 transition-opacity hover:opacity-100 focus-within:opacity-100')}>{children}</div>
    </div>
  );
}

/** Summarizes the open chat's earlier messages, unless its agent is working. */
function compact(status: TState['status'], follow: () => void) {
  const id = activeId.value;
  if (!id || status === 'running' || status === 'approval') {
    return;
  }

  follow();
  void api.agent.compact(id);
}

export function Chat({ sidebarOpen, paneOpen }: { sidebarOpen: boolean; paneOpen: boolean }) {
  const id = activeId.value;
  const st = stateOf(id);
  const { calmSeq, isLoaded } = useCalmSeq(id);
  const { ref: scroller, follow, atBottom } = useStickToBottom<HTMLDivElement>(id, !id || isLoaded);
  const { draft, setDraft, setThreadDraft, settleDraft } = useDraft(id);
  const input = useRef<HTMLTextAreaElement>(null);
  const curThread = threads.value.find((thread) => thread.id === id);
  const running = st.status === 'running';
  // During a huddle the moderator's work is its own business (its avatar shows it, its trace has the detail): no "Working on it" line.
  const huddleLive = !!huddle.value && huddle.value.status !== 'ended';
  const { hasAssistant, pendingAsk } = useMemo(() => scanBlocks(st.blocks), [st.blocks]);
  const compactNow = () => compact(st.status, follow);

  useStopOnEscape(st.status);
  useComposerFocus(id, input, follow);
  const { rewindPreview, chooseRewind, handleRewind, handleFork } = useHistoryActions({ id, input, setDraft, setThreadDraft });

  const suggest = (text: string) => {
    setDraft(text);
    focusFitted(input);
  };

  const composer = (
    <Composer
      id={id}
      thread={curThread}
      st={st}
      empty={st.blocks.length === 0}
      huddleLive={huddleLive}
      draft={draft}
      setDraft={setDraft}
      settleDraft={settleDraft}
      input={input}
      follow={follow}
      onCompact={compactNow}
    />
  );

  return (
    <main class="flex min-w-0 flex-1 flex-col bg-background">
      <RewindDialog preview={rewindPreview} onChoose={chooseRewind} />
      <ChatHeader
        id={id}
        thread={curThread}
        st={st}
        hasAssistant={hasAssistant}
        asking={!!pendingAsk}
        sidebarOpen={sidebarOpen}
        paneOpen={paneOpen}
        follow={follow}
        onCompact={compactNow}
      />
      <HuddleStrip thread={curThread} isRunning={running} />
      <HuddleDialog open={huddleDialog.value !== null} threadId={id} start={huddleDialog.value ?? undefined} onClose={() => (huddleDialog.value = null)} />

      <QuoteOnSelect root={scroller} onAdd={() => input.current?.focus()} />
      {st.blocks.length === 0 ? (
        <EmptyChat id={id} scroller={scroller} onSuggestion={suggest}>
          {composer}
        </EmptyChat>
      ) : (
        <>
          <Transcript id={id} st={st} scroller={scroller} calmSeq={calmSeq} huddleLive={huddleLive} onRewind={handleRewind} onFork={handleFork} />

          <ChatFooter atBottom={atBottom} follow={follow} pendingAsk={pendingAsk}>
            {composer}
          </ChatFooter>
        </>
      )}
    </main>
  );
}
