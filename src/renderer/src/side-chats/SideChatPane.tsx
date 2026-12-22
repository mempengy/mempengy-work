import { ArrowRight, Square } from 'lucide-preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { threads } from '@/state';
import { ensureLoaded, sendThreadMessage, stateOf, states, stopThread } from '@/agent';
import type { SideChatInfo } from '../../../shared/ipc';
import { updateSideChatTitle } from '@/tabs';
import { Button } from '../components/ui/button';
import { Blocks } from '../components/chat/Blocks';
import { Calm } from '../components/chat/enter';
import { ThinkingRow } from '../components/chat/ThinkingRow';
import { AskPanel } from '../components/chat/ask';
import { useStickToBottom } from '../components/ui/motion';
import { withQuotes } from '@/quotes';
import { shouldShowInitialThinking, thinkingStartedAt, type Block } from '../../../shared/transcript';
import { api } from '@/api';
import { draftLabel } from '@/tool-drafts';
import { copy } from '../../../themes/active';

export function SideChatPane({ parentId, threadId }: { parentId: string; threadId: string }) {
  const [info, setInfo] = useState<SideChatInfo | null>(null);
  const [sourceLoaded, setSourceLoaded] = useState(false);
  const [draft, setDraft] = useState('');
  const st = stateOf(threadId);
  const loaded = states.value[threadId];
  const { ref: scrollRef } = useStickToBottom<HTMLDivElement>(threadId, !!loaded);
  const calm = useRef<{ id: string; seq: number | null }>({ id: threadId, seq: null });
  if (calm.current.id !== threadId) {
    calm.current = { id: threadId, seq: null };
  }

  if (calm.current.seq === null && loaded) {
    calm.current.seq = loaded.status === 'running' && loaded.blocks.length <= 1 ? 0 : loaded.seq;
  }

  const running = st.status === 'running';
  const calmSeq = running ? (calm.current.seq ?? 0) : Infinity;
  const row = info?.thread;
  const source = info?.source;
  useEffect(() => {
    void ensureLoaded(threadId);
  }, [threadId]);
  useEffect(() => {
    let live = true;
    void api.sideChats
      .list(parentId)
      .then((rows) => {
        if (live) {
          const sideChat = rows.find((x) => x.thread.id === threadId) ?? null;
          setInfo(sideChat);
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
  }, [parentId, threadId, threads.value]);
  const pendingAsk = [...st.blocks].reverse().find((b): b is Extract<Block, { kind: 'ask' }> => b.kind === 'ask' && b.status === 'pending');
  const busy = st.status === 'running' || st.status === 'approval';
  const thinking = shouldShowInitialThinking(st);
  const writing = draftLabel(threadId);
  const submit = () => {
    const question = draft.trim();
    if (!question || busy) {
      return;
    }

    const first = !st.blocks.some((b) => b.kind === 'user');
    const message = first && source?.quote ? withQuotes(question, [{ text: source.quote, from: source.label }]) : question;
    setDraft('');
    void sendThreadMessage(threadId, message);
  };

  if (!sourceLoaded) {
    return <div class="grid h-full place-items-center text-xs text-muted-foreground">{copy.sideChats.loading}</div>;
  }

  if (!row) {
    return <div class="grid h-full place-items-center text-xs text-muted-foreground">{copy.sideChats.gone}</div>;
  }

  return (
    <div class="flex h-full flex-col">
      {source && (
        <div class="shrink-0 border-b px-3 py-2.5">
          <div class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{source.label}</div>
          {source.quote && <div class="mt-1 line-clamp-3 border-l-2 border-primary/40 pl-2 text-xs text-muted-foreground">{source.quote}</div>}
        </div>
      )}
      <div ref={scrollRef} class="scroll-y min-h-0 flex-1">
        {st.blocks.length === 0 && !thinking ? (
          <div class="grid h-full place-items-center px-6 text-center">
            <div class="text-sm text-muted-foreground">{copy.sideChats.ask}</div>
          </div>
        ) : (
          <Calm.Provider value={calmSeq}>
            <div class="flex flex-col gap-3 px-3 py-4">
              {st.blocks.length > 0 && <Blocks st={st} status={st.status} threadId={threadId} />}
              {(thinking || (st.status === 'running' && writing)) && (
                <ThinkingRow
                  label={st.compacting ? copy.chat.status.summarizing : (writing ?? copy.chat.status.working)}
                  startedAt={writing && !thinking ? undefined : thinkingStartedAt(st)}
                />
              )}
            </div>
          </Calm.Provider>
        )}
      </div>
      {pendingAsk && (
        <div class="shrink-0 px-3">
          <AskPanel b={pendingAsk} threadId={threadId} />
        </div>
      )}
      <div class="shrink-0 border-t p-2.5">
        <div class="flex items-end gap-2 rounded-lg border bg-background p-2 transition-colors focus-within:border-foreground/25 dark:focus-within:border-highlight/20">
          <textarea
            rows={2}
            value={draft}
            placeholder={!sourceLoaded ? copy.sideChats.loading : busy ? copy.sideChats.working : copy.sideChats.followUp}
            disabled={busy || !sourceLoaded}
            class="max-h-36 min-h-10 flex-1 resize-none bg-transparent px-1 py-1 text-[13px] outline-none placeholder:text-muted-foreground disabled:opacity-60"
            onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          {busy ? (
            <Button size="icon" variant="outline" title={copy.sideChats.stop} onClick={() => void stopThread(threadId)}>
              <Square size={12} />
            </Button>
          ) : (
            <Button size="icon" disabled={!sourceLoaded || !draft.trim()} title={copy.common.send} onClick={submit}>
              <ArrowRight size={14} />
            </Button>
          )}
        </div>
        <div class="mt-1 px-1 text-[11px] text-muted-foreground">{copy.sideChats.keys}</div>
      </div>
    </div>
  );
}
