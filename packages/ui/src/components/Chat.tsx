import { ConnectorSignIn } from './chat/ConnectorSignIn';
import type { ReactNode, RefObject } from 'react';
import { useEffect, useMemo, useRef } from 'react';
import { stateOf } from '@/agent';
import { hasPendingBubbles, isBeingSent } from '@/session-progress';
import { workspaceStarting } from '@/tool-drafts';
import { composerDraftOf, createdThreadIds, draftText, setComposerDraft, setDraftText } from '@/state';
import { useComposerKey, usePaneContext, usePaneThread, usePaneThreadId } from '@/pane-context';
import { isPlanApproval, type Block, type TState } from '@mempengy/shared/transcript';
import { cn } from '@/lib/utils';
import { useStickToBottom } from './ui/motion';
import { api } from '@/api';
import { useFollowOnSend } from '@/chat-sends';
import { QuoteOnSelect } from './chat/QuoteOnSelect';
import { AskPanel } from './chat/ask-panel';
import { RewindDialog } from './chat/RewindDialog';
import { chatSlots } from '../chat-slots';
import { ChatHeader } from './chat/ChatHeader';
import { BackgroundStatus } from './chat/BackgroundStatus';
import { Composer } from './chat/Composer';
import { EmptyChat } from './chat/EmptyChat';
import { JumpToLatest } from './chat/JumpToLatest';
import { Transcript } from './chat/Transcript';
import { focusFitted, useCalmSeq, useComposerFocus, useHistoryActions, useStopOnEscape } from './chat/chat-hooks';
import { copy } from '@mempengy/themes/active';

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

/**
 * The text in the box: kept per split pane and chat, so that it stays with the chat it was typed in and two panes never share it.
 * The top-left pane's new chat also keeps it for the next start of the app.
 */
function useDraft(paneId: string, id: string | null, shouldPersist: boolean) {
  const saved = composerDraftOf(paneId, id);
  const draft = saved ?? (id === null && shouldPersist ? draftText.value : '');
  const setDraftOf = (threadId: string | null, value: string) => {
    if (threadId === null && shouldPersist) {
      setDraftText(value, paneId);
    } else {
      setComposerDraft(paneId, threadId, value);
    }
  };

  const setDraft = (value: string) => setDraftOf(id, value);
  const setThreadDraft = (threadId: string, value: string) => setComposerDraft(paneId, threadId, value);

  /** A message that was taken is no longer a draft, unless the user has typed on. One that was not stays, also in a chat made for it. */
  const clearSentDraft = (threadId: string | null, submitted: string) => {
    const current = composerDraftOf(paneId, threadId) ?? (threadId === null && shouldPersist ? draftText.peek() : '');
    if (current === submitted) {
      setDraftOf(threadId, '');
    }
  };

  return { draft, setDraft, setThreadDraft, clearSentDraft };
}

/** What the jump button says while the view is held at a reply: what is under it. */
function findJumpLabel(st: TState, heldId: number | null): string | undefined {
  if (heldId === null) {
    return undefined;
  }

  if (st.status === 'approval') {
    return copy.chat.list.needsApproval;
  }

  if (st.blocks.some((block) => block.kind === 'text' && block.id > heldId)) {
    return copy.chat.list.newReply;
  }

  return st.status === 'running' ? copy.chat.status.working : undefined;
}

/** The chat's scroller: it follows new messages, and holds at the start of a long reply. */
function useChatScroll(id: string | null, bubbleKey: string, isLoaded: boolean, st: TState) {
  const scrollKey = useRef<{ id: string | null; key: string }>({ id, key: id ?? bubbleKey });
  if (scrollKey.current.id !== id) {
    const isMaterializing = scrollKey.current.id === null && id !== null;
    scrollKey.current = { id, key: isMaterializing ? scrollKey.current.key : (id ?? bubbleKey) };
  }

  const isReady = !id || isLoaded || createdThreadIds.value.has(id);
  const { ref, follow, jump, atBottom, heldId } = useStickToBottom<HTMLDivElement>(scrollKey.current.key, isReady, {
    getNewestId: () => stateOf(id).blocks.at(-1)?.id ?? 0
  });

  return { scroller: ref, follow, jump, atBottom, jumpLabel: findJumpLabel(st, heldId) };
}

interface ChatFooterProps {
  threadId: string | null;
  atBottom: boolean;
  jumpLabel: string | undefined;
  jump: () => void;
  pendingAsk: AskBlock | undefined;
  children: ReactNode;
}

/** The composer under the messages, with what waits for an answer above it: the agent's question, or else a feature's card. */
function ChatFooter({ threadId, atBottom, jumpLabel, jump, pendingAsk, children }: ChatFooterProps) {
  const { ComposerNote, composerCard } = chatSlots;
  const FeatureCard = !pendingAsk && composerCard?.isShown(threadId) ? composerCard.Component : undefined;

  return (
    <div className="relative shrink-0 px-6 pb-5 pt-1">
      <div className="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-gradient-to-t from-background to-transparent" />
      <JumpToLatest atBottom={atBottom} label={jumpLabel} onJump={jump} />
      {pendingAsk && <AskPanel key={pendingAsk.callId} b={pendingAsk} />}
      {FeatureCard && <FeatureCard threadId={threadId} />}
      {/* One line for what is going on now: who is replying on the left, background jobs on the right. */}
      <div className="@container mx-auto flex w-full max-w-3xl items-end gap-3">
        <div className="min-w-0 flex-1">{ComposerNote && <ComposerNote threadId={threadId} />}</div>
        {threadId && <BackgroundStatus key={threadId} threadId={threadId} />}
      </div>
      <div className={cn((pendingAsk || FeatureCard) && 'opacity-60 transition-opacity hover:opacity-100 focus-within:opacity-100')}>{children}</div>
    </div>
  );
}

/** Puts a suggested message in the box, ready to edit. */
function suggestDraft(text: string, setDraft: (value: string) => void, input: RefObject<HTMLTextAreaElement | null>) {
  setDraft(text);
  focusFitted(input);
}

/** What a feature shows at the top of the chat. */
function renderStrip(threadId: string | null, isRunning: boolean) {
  const { ChatStrip } = chatSlots;

  return ChatStrip && <ChatStrip threadId={threadId} isRunning={isRunning} />;
}

/** Summarizes the open chat's earlier messages, unless its agent is working. */
function compact(id: string | null, status: TState['status'], follow: () => void) {
  if (!id || status === 'running' || status === 'approval') {
    return;
  }

  follow();
  void api.agent.compact(id);
}

/**
 * Whether a chat without messages is a new one. One whose messages are still being read is not, and keeps the chat's layout until they
 * arrive; nor is one whose first message is on its way, which says how far its session is.
 */
function isNewChat(id: string | null, isLoaded: boolean, bubbleKey: string): boolean {
  if (hasPendingBubbles(bubbleKey)) {
    return false;
  }

  if (id === null) {
    return true;
  }

  return !isBeingSent(id) && !workspaceStarting.value[id]?.phase && (createdThreadIds.value.has(id) || isLoaded);
}

/** `isCovered`: a right pane floats over the chat in a narrow split pane. `obscured`: a full-width right pane hides it. */
export function Chat({ sidebarOpen, paneOpen, obscured, isCovered }: { sidebarOpen: boolean; paneOpen: boolean; obscured?: boolean; isCovered?: boolean }) {
  const pane = usePaneContext();
  const id = usePaneThreadId();
  const composerKey = useComposerKey();
  const bubbleKey = id ?? composerKey;
  const st = stateOf(id);
  const { calmSeq, isLoaded } = useCalmSeq(id);
  const { scroller, follow, jump, atBottom, jumpLabel } = useChatScroll(id, bubbleKey, isLoaded, st);
  const shouldPersistDraft = !pane || pane.isTopLeft;
  const { draft, setDraft, setThreadDraft, clearSentDraft } = useDraft(pane?.paneId ?? '', id, shouldPersistDraft);
  const input = useRef<HTMLTextAreaElement>(null);
  const curThread = usePaneThread();
  const running = st.status === 'running';
  const { hasAssistant, pendingAsk } = useMemo(() => scanBlocks(st.blocks), [st.blocks]);
  const compactNow = () => compact(id, st.status, follow);
  const hasBlocks = st.blocks.length > 0;
  const isNewChatView = !hasBlocks && isNewChat(id, isLoaded, bubbleKey);
  // Once its first message is in, a chat made here no longer needs to be waited for.
  useEffect(() => {
    if (id && hasBlocks && createdThreadIds.peek().has(id)) {
      createdThreadIds.value = new Set([...createdThreadIds.peek()].filter((created) => created !== id));
    }
  }, [id, hasBlocks]);

  useStopOnEscape(id, st.status, pane ? pane.isFocused : true);
  useComposerFocus(id, input, follow, pane ? pane.isFocused : true);
  useFollowOnSend(id, follow);
  const { rewindPreview, chooseRewind, handleRewind, handleFork } = useHistoryActions({ id, input, setDraft, setThreadDraft });

  const strip = renderStrip(id, running);

  const composer = (
    <Composer
      id={id}
      thread={curThread}
      st={st}
      empty={isNewChatView}
      draft={draft}
      setDraft={setDraft}
      clearSentDraft={clearSentDraft}
      input={input}
      onCompact={compactNow}
    />
  );

  return (
    <main
      aria-hidden={obscured}
      className={cn(
        'relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background transition-[opacity,transform] duration-[320ms] ease-[var(--ease)] motion-reduce:transition-none',
        obscured && 'pointer-events-none -translate-x-2 opacity-0'
      )}
    >
      <RewindDialog preview={rewindPreview} onChoose={chooseRewind} />
      <ChatHeader
        id={id}
        thread={curThread}
        st={st}
        hasAssistant={hasAssistant}
        asking={!!pendingAsk}
        isNewChatView={isNewChatView}
        sidebarOpen={sidebarOpen}
        paneOpen={paneOpen}
        canDragWindow={!obscured && !isCovered}
        follow={follow}
        onCompact={compactNow}
      />

      <QuoteOnSelect root={scroller} onAdd={() => input.current?.focus()} />
      {isNewChatView ? (
        <>
          {strip}
          <EmptyChat id={id} scroller={scroller} onSuggestion={(text) => suggestDraft(text, setDraft, input)}>
            {composer}
          </EmptyChat>
        </>
      ) : (
        <>
          <Transcript id={id} bubbleKey={bubbleKey} st={st} scroller={scroller} calmSeq={calmSeq} onRewind={handleRewind} onFork={handleFork} header={strip} />

          <ConnectorSignIn id={id} />
          <ChatFooter
            threadId={id}
            atBottom={atBottom}
            jumpLabel={jumpLabel}
            jump={jump}
            pendingAsk={pendingAsk && !isPlanApproval(pendingAsk) ? pendingAsk : undefined}
          >
            {composer}
          </ChatFooter>
        </>
      )}
    </main>
  );
}
