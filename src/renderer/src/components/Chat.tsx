import { ArrowDown, Square } from 'lucide-preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { clearQuotes, splitQuotes } from '@/quotes';
import { draftLabel } from '@/tool-drafts';
import { isGroupable } from '@/groups';
import { forkThread, rewindTo, stateOf, states, stopRun } from '@/agent';
import { activeId, composerFocusTick, draftText, setDraftText, settings, threads } from '@/state';
import { pendingApproval, shouldShowInitialThinking, thinkingStartedAt, type Block } from '../../../shared/transcript';
import type { RewindPreview } from '../../../shared/ipc';
import { cn } from '@/lib/utils';
import { Caret, useStickToBottom } from './ui/motion';
import { api } from '@/api';
import { Blocks } from './chat/Blocks';
import { Calm } from './chat/enter';
import { QuoteOnSelect } from './chat/QuoteOnSelect';
import { ThinkingRow } from './chat/ThinkingRow';
import { AskPanel } from './chat/ask';
import { RewindDialog } from './chat/RewindDialog';
import { HuddleRoster } from '../huddle/components/HuddleRoster';
import { openTrace } from '../huddle/components/huddle-messages';
import { huddle, huddleDialog } from '../huddle/state';
import { ReplyingLine } from '../huddle/components/ReplyingLine';
import { HuddleDialog } from '../huddle/components/HuddleDialog';
import { ChatHeader } from './chat/ChatHeader';
import { Composer } from './chat/Composer';
import { EmptyChat } from './chat/EmptyChat';
import { fitHeight } from './chat/fit-height';
import { copy } from '../../../themes/active';

export function Chat({ sidebarOpen, paneOpen }: { sidebarOpen: boolean; paneOpen: boolean }) {
  const id = activeId.value;
  const st = stateOf(id);
  // What was already in the chat when it was opened shows at once; see Calm.
  const calm = useRef<{ id: string | null; seq: number | null }>({ id: null, seq: null });
  if (calm.current.id !== id) {
    calm.current = { id, seq: null };
  }

  const loaded = id ? states.value[id] : undefined;
  if (calm.current.seq === null && loaded) {
    calm.current.seq = loaded.status === 'running' && loaded.blocks.length <= 1 ? 0 : loaded.seq;
  } // a message just sent in a new chat still animates in

  const calmSeq = calm.current.seq ?? 0;
  const { ref: scroller, follow, atBottom } = useStickToBottom<HTMLDivElement>(id, !id || !!loaded);
  const [threadDraft, setThreadDraft] = useState('');
  const [rewindAsk, setRewindAsk] = useState<{ id: string; idx: number; preview: RewindPreview } | null>(null);
  const draft = id === null ? draftText.value : threadDraft;
  const setDraft = (v: string) => (id === null ? setDraftText(v) : setThreadDraft(v));
  const input = useRef<HTMLTextAreaElement>(null);
  const curThread = threads.value.find((t) => t.id === id);
  const running = st.status === 'running';
  const thinking = shouldShowInitialThinking(st);
  const writing = draftLabel(id);
  // When the last block is a thought or tool call, its activity row is live and shows the draft itself; a second row would repeat it.
  const lastBlock = st.blocks[st.blocks.length - 1];
  const groupLive = !!lastBlock && isGroupable(lastBlock);
  // During a huddle the moderator's work is its own business (its avatar shows it, its trace has the detail): no "Working on it" line.
  const huddleLive = !!huddle.value && huddle.value.status !== 'ended';
  const { hasAssistant, pendingAsk } = useMemo(() => {
    let assistant = false;
    let ask: Extract<Block, { kind: 'ask' }> | undefined;
    for (let i = st.blocks.length - 1; i >= 0; i--) {
      const b = st.blocks[i];
      if (!assistant && b.kind !== 'user') {
        assistant = true;
      }

      if (!ask && b.kind === 'ask' && b.status === 'pending') {
        ask = b;
      }

      if (assistant && ask) {
        break;
      }
    }

    return { hasAssistant: assistant, pendingAsk: ask };
  }, [st.blocks]);
  const blocked = st.status === 'approval';
  const compactNow = () => {
    const id = activeId.value;
    if (!id || running || blocked) {
      return;
    }

    follow();
    void api.agent.compact(id);
  };

  // Esc stops a run from anywhere, unless a menu or dialog is using it.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role=menu],[role=dialog]')) {
        return;
      }

      if (st.status === 'running' || st.status === 'approval') {
        void stopRun();
      }
    };

    addEventListener('keydown', h);

    return () => removeEventListener('keydown', h);
  }, [st.status]);
  // Focus the composer when switching chats or starting a new chat, re-pin to the bottom, and fit textarea height to any persisted draft.
  const focusTick = composerFocusTick.value;
  useEffect(() => {
    follow();
    const fitAndFocus = () => {
      const el = input.current;
      if (!el) {
        return;
      }

      // Not while the onboarding dialog is up: the composer would take the typing meant for it.
      if (settings.value?.onboarded !== false) {
        el.focus();
      }

      fitHeight(el);
    };

    fitAndFocus();
    const raf = requestAnimationFrame(fitAndFocus);
    clearQuotes();

    return () => cancelAnimationFrame(raf);
  }, [id, focusTick]);

  const doRewind = useCallback(
    (tid: string, idx: number, restoreFiles: boolean) =>
      void rewindTo(tid, idx, restoreFiles).then((res) => {
        if (!res) {
          return;
        }

        const { question } = splitQuotes(res.text);
        setDraft(question || res.text);
        input.current?.focus();
      }),
    [id]
  );
  const handleRewind = useCallback(
    (idx: number) => {
      if (!id) {
        return;
      }

      // With file changes to put back, ask first; otherwise rewind straight away.
      void api.threads
        .rewindPreview(id, idx)
        .catch(() => null)
        .then((p) => (p?.files.length ? setRewindAsk({ id, idx, preview: p }) : doRewind(id, idx, false)));
    },
    [id, doRewind]
  );
  const handleFork = useCallback(
    (idx: number, text: string) => {
      if (!id) {
        return;
      }

      void forkThread(id, idx).then((forked) => {
        if (!forked) {
          return;
        }

        const { question } = splitQuotes(text);
        setThreadDraft(question || text);
        requestAnimationFrame(() => {
          if (!input.current) {
            return;
          }

          input.current.focus();
          fitHeight(input.current);
        });
      });
    },
    [id]
  );

  const empty = st.blocks.length === 0;
  const suggest = (text: string) => {
    setDraft(text);
    requestAnimationFrame(() => {
      if (!input.current) {
        return;
      }

      input.current.focus();
      fitHeight(input.current);
    });
  };

  const composer = (
    <Composer
      id={id}
      thread={curThread}
      st={st}
      empty={empty}
      huddleLive={huddleLive}
      draft={draft}
      setDraft={setDraft}
      input={input}
      follow={follow}
      onCompact={compactNow}
    />
  );

  return (
    <main class="flex min-w-0 flex-1 flex-col bg-background">
      <RewindDialog
        preview={rewindAsk?.preview ?? null}
        onChoose={(choice) => {
          const ask = rewindAsk;
          setRewindAsk(null);
          if (ask && choice) {
            doRewind(ask.id, ask.idx, choice === 'files');
          }
        }}
      />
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
      {huddle.value && huddle.value.status !== 'ended' && curThread && (
        <HuddleRoster
          threadId={curThread.id}
          info={huddle.value}
          working={st.status === 'running' && huddle.value.status !== 'paused'}
          onOpenMember={(m) => openTrace(m.threadId, m.name)}
        />
      )}
      <HuddleDialog open={huddleDialog.value !== null} threadId={id} start={huddleDialog.value ?? undefined} onClose={() => (huddleDialog.value = null)} />

      <QuoteOnSelect root={scroller} onAdd={() => input.current?.focus()} />
      {empty ? (
        <EmptyChat id={id} scroller={scroller} onSuggestion={suggest}>
          {composer}
        </EmptyChat>
      ) : (
        <>
          <div ref={scroller} class="scroll-y flex-1">
            <Calm.Provider value={running ? calmSeq : Infinity}>
              <div key={id} class="mx-auto flex max-w-3xl flex-col gap-3 px-6 pt-6 pb-[10vh]">
                <Blocks
                  st={st}
                  status={st.status}
                  actionsFor={id ?? undefined}
                  onRewind={id ? handleRewind : undefined}
                  onFork={id ? handleFork : undefined}
                  scrollRef={scroller}
                />
                {st.status === 'stopped' && (
                  <div class="flex items-center gap-2 text-xs text-muted-foreground">
                    <Square size={10} fill="currentColor" />
                    {copy.chat.status.stopped}
                  </div>
                )}
                {(thinking || (running && writing && !groupLive)) && !huddleLive && (
                  <ThinkingRow
                    label={st.compacting ? copy.chat.status.summarizing : (writing ?? copy.chat.status.working)}
                    startedAt={writing && !thinking ? undefined : thinkingStartedAt(st)}
                  />
                )}
                {blocked && pendingApproval(st) && (
                  <p class="flex items-center gap-1 text-muted-foreground">
                    {copy.chat.status.waiting}
                    <Caret />
                  </p>
                )}
              </div>
            </Calm.Provider>
          </div>

          <div class="relative shrink-0 px-6 pb-5 pt-1">
            <div class="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-gradient-to-t from-background to-transparent" />
            <div
              class={cn(
                'pointer-events-none absolute inset-x-0 -top-11 z-10 flex justify-center transition-[opacity,transform] duration-200 ease-[var(--ease)]',
                !atBottom ? 'translate-y-0 scale-100 opacity-100' : 'translate-y-2 scale-90 opacity-0'
              )}
            >
              <button
                type="button"
                tabIndex={!atBottom ? 0 : -1}
                aria-label={copy.chat.list.jumpToLatest}
                onClick={follow}
                class={cn(
                  'grid size-8 place-items-center rounded-full border bg-card/90 text-muted-foreground shadow-popover backdrop-blur-md transition-colors hover:bg-accent hover:text-foreground',
                  !atBottom && 'pointer-events-auto'
                )}
              >
                <ArrowDown size={14} />
              </button>
            </div>
            {pendingAsk && <AskPanel key={pendingAsk.callId} b={pendingAsk} />}
            <ReplyingLine />
            <div class={cn(pendingAsk && 'opacity-60 transition-opacity hover:opacity-100 focus-within:opacity-100')}>{composer}</div>
          </div>
        </>
      )}
    </main>
  );
}
