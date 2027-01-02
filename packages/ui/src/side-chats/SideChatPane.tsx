import { ArrowRight, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { threads } from '@/state';
import { ensureLoaded, loadedStateOf, sendThreadMessage, stateOf, stopThread } from '@/agent';
import type { SideChatInfo } from '@mempengy/shared/ipc';
import { updateSideChatTitle } from '@/tabs';
import { Button } from '../components/ui/button';
import { Blocks } from '../components/chat/Blocks';
import { Calm } from '../components/chat/enter';
import { WorkingRow } from '../components/chat/WorkingRow';
import { AskPanel } from '../components/chat/ask-panel';
import { useStickToBottom } from '../components/ui/motion';
import { useFollowOnSend } from '@/chat-sends';
import { withQuotes } from '@/quotes';
import { isPlanApproval, shouldShowInitialThinking, thinkingStartedAt, type Block, type TState } from '@mempengy/shared/transcript';
import { api } from '@/api';
import { draftLabel, draftOf } from '@/components/chat/draft-words';
import { copy } from '@mempengy/themes/active';

/** The side chat's record, with where it was started from. Read again when the chat list changes. */
function useSideChat(parentId: string, threadId: string) {
  const [detail, setDetail] = useState<SideChatInfo | null>(null);
  const [sourceLoaded, setSourceLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    void api.sideChats
      .list(parentId)
      .then((rows) => {
        if (live) {
          const sideChat = rows.find((item) => item.thread.id === threadId) ?? null;
          setDetail(sideChat);
          if (sideChat) {
            updateSideChatTitle(parentId, threadId, sideChat.thread.title);
          }

          setSourceLoaded(true);
        }
      })
      .catch(() => {
        if (live) {
          setSourceLoaded(true);
        }
      });

    return () => {
      live = false;
    };
    // `threads.value` is a signal read, listed so a rename is picked up.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [parentId, threadId, threads.value]);

  return { detail, sourceLoaded };
}

/** How much of the chat was already there when it was opened: that part does not animate in. */
function useCalmSeq(threadId: string, running: boolean) {
  const loaded = loadedStateOf(threadId);
  const calm = useRef<{ id: string; seq: number | null }>({ id: threadId, seq: null });
  if (calm.current.id !== threadId) {
    calm.current = { id: threadId, seq: null };
  }

  if (calm.current.seq === null && loaded) {
    calm.current.seq = loaded.status === 'running' && loaded.blocks.length <= 1 ? 0 : loaded.seq;
  }

  return running ? (calm.current.seq ?? 0) : Infinity;
}

export function SideChatPane({ parentId, threadId }: { parentId: string; threadId: string }) {
  const { detail, sourceLoaded } = useSideChat(parentId, threadId);
  const [draft, setDraft] = useState('');
  const st = stateOf(threadId);
  const { ref: scrollRef, follow } = useStickToBottom<HTMLDivElement>(threadId, !!loadedStateOf(threadId), {
    getNewestId: () => stateOf(threadId).blocks.at(-1)?.id ?? 0
  });
  useFollowOnSend(threadId, follow);
  const calmSeq = useCalmSeq(threadId, st.status === 'running');
  const source = detail?.source;
  useEffect(() => {
    void ensureLoaded(threadId);
  }, [threadId]);
  const pendingAsk = [...st.blocks].reverse().find((block): block is Extract<Block, { kind: 'ask' }> => block.kind === 'ask' && block.status === 'pending');
  const busy = st.status === 'running' || st.status === 'approval';
  const submit = () => {
    const question = draft.trim();
    if (!question || busy) {
      return;
    }

    const first = !st.blocks.some((block) => block.kind === 'user');
    const message = first && source?.quote ? withQuotes(question, [{ text: source.quote, from: source.label }]) : question;
    setDraft('');
    void sendThreadMessage(threadId, message);
  };

  if (!sourceLoaded) {
    return <div className="grid h-full place-items-center text-xs text-muted-foreground">{copy.sideChats.loading}</div>;
  }

  if (!detail?.thread) {
    return <div className="grid h-full place-items-center text-xs text-muted-foreground">{copy.sideChats.gone}</div>;
  }

  return (
    <div className="flex h-full flex-col">
      {source && (
        <div className="shrink-0 border-b px-3 py-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{source.label}</div>
          {source.quote && <div className="mt-1 line-clamp-3 border-l-2 border-primary/40 pl-2 text-xs text-muted-foreground">{source.quote}</div>}
        </div>
      )}
      <div ref={scrollRef} className="scroll-y min-h-0 flex-1">
        <SideChatLog threadId={threadId} st={st} calmSeq={calmSeq} />
      </div>
      {pendingAsk && !isPlanApproval(pendingAsk) && (
        <div className="shrink-0 px-3">
          <AskPanel b={pendingAsk} threadId={threadId} />
        </div>
      )}
      <SideChatComposer threadId={threadId} draft={draft} busy={busy} onInput={setDraft} onSubmit={submit} />
    </div>
  );
}

function SideChatLog({ threadId, st, calmSeq }: { threadId: string; st: TState; calmSeq: number }) {
  const thinking = shouldShowInitialThinking(st);
  const draft = draftOf(threadId);
  // After a thought or a call, the activity group says what is being written.
  const isDrafting = st.status === 'running' && !!draft && st.blocks.at(-1)?.kind === 'text';
  if (st.blocks.length === 0 && !thinking) {
    return (
      <div className="grid h-full place-items-center px-6 text-center">
        <div className="text-sm text-muted-foreground">{copy.sideChats.ask}</div>
      </div>
    );
  }

  return (
    <Calm.Provider value={calmSeq}>
      <div className="flex flex-col gap-3 px-3 py-4">
        {st.blocks.length > 0 && <Blocks st={st} status={st.status} threadId={threadId} />}
        {(thinking || isDrafting) && (
          <WorkingRow
            label={st.compacting ? copy.chat.status.summarizing : undefined}
            peek={draft && !st.compacting ? draftLabel(draft) : undefined}
            startedAt={thinkingStartedAt(st)}
          />
        )}
      </div>
    </Calm.Provider>
  );
}

/** The follow-up box. It is shown only once the chat's source has loaded. */
function SideChatComposer({
  threadId,
  draft,
  busy,
  onInput,
  onSubmit
}: {
  threadId: string;
  draft: string;
  busy: boolean;
  onInput: (text: string) => void;
  onSubmit: () => void;
}) {
  return (
    <div className="shrink-0 border-t p-2.5">
      <div className="flex items-end gap-2 rounded-lg border bg-background p-2 transition-colors focus-within:border-foreground/25 dark:focus-within:border-highlight/20">
        <textarea
          rows={2}
          value={draft}
          placeholder={busy ? copy.sideChats.working : copy.sideChats.followUp}
          disabled={busy}
          className="max-h-36 min-h-10 flex-1 resize-none bg-transparent px-1 py-1 text-[13px] outline-none placeholder:text-muted-foreground disabled:opacity-60"
          onChange={(e) => onInput((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onSubmit();
            }
          }}
        />
        {busy ? (
          <Button size="icon" variant="outline" title={copy.sideChats.stop} onClick={() => void stopThread(threadId)}>
            <Square size={12} />
          </Button>
        ) : (
          <Button size="icon" disabled={!draft.trim()} title={copy.common.send} onClick={onSubmit}>
            <ArrowRight size={14} />
          </Button>
        )}
      </div>
      <div className="mt-1 px-1 text-[11px] text-muted-foreground">{copy.sideChats.keys}</div>
    </div>
  );
}
