import { ArrowUp, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/api';
import { queueOf, unqueue } from '@/agent';
import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/textarea';
import type { Queued } from '@mempengy/shared/queue';
import { copy } from '@mempengy/themes/active';

/** A message that has not reached the sub-agent: waiting for its next step, or left behind when it finished. */
function Waiting({ threadId, message, isWorking }: { threadId: string; message: Queued; isWorking: boolean }) {
  return (
    <div className="enter-soft flex items-center gap-2 rounded-md bg-muted/60 py-1 pl-2.5 pr-1 text-xs">
      <span className="min-w-0 flex-1 truncate" title={message.text}>
        {message.text}
      </span>
      {isWorking ? (
        <span className="shrink-0 text-muted-foreground">{copy.pane.subagents.waiting}</span>
      ) : (
        <>
          <span className="shrink-0 text-warning">{copy.pane.subagents.notDelivered}</span>
          <button className="shrink-0 rounded-md px-1.5 py-0.5 text-primary hover:bg-primary/10" onClick={() => void api.queue.release(threadId, message.id)}>
            {copy.pane.subagents.sendToChat}
          </button>
        </>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        className="shrink-0 text-foreground"
        aria-label={copy.chat.queue.remove}
        onClick={() => void unqueue(threadId, message.id)}
      >
        <X size={12} />
      </Button>
    </div>
  );
}

/** Under a sub-agent's trace: what is on its way to it, and, while it works, a box to tell it something. */
export function SubagentInput({ threadId, callId, isWorking }: { threadId: string; callId: string; isWorking: boolean }) {
  const [draft, setDraft] = useState('');
  const [isRefused, setRefused] = useState(false);
  const waiting = queueOf(threadId).items.filter((message) => message.to === callId);
  if (!isWorking && !waiting.length) {
    return null;
  }

  const send = async () => {
    const text = draft.trim();
    if (!text) {
      return;
    }

    setDraft('');
    const isSent = await api.subagent.steer(threadId, callId, text);
    setRefused(!isSent);
    if (!isSent) {
      setDraft(text);
    }
  };

  return (
    <div className="shrink-0 space-y-2 border-t px-4 py-3">
      {waiting.map((message) => (
        <Waiting key={message.id} threadId={threadId} message={message} isWorking={isWorking} />
      ))}
      {isWorking && (
        <div className="flex items-center gap-2">
          <Textarea
            rows={1}
            className="max-h-32 resize-none [field-sizing:content]"
            value={draft}
            placeholder={copy.pane.subagents.placeholder}
            aria-label={copy.pane.subagents.placeholder}
            onChange={(e) => {
              setDraft(e.currentTarget.value);
              setRefused(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <Button size="icon" className="shrink-0" aria-label={copy.pane.subagents.send} disabled={!draft.trim()} onClick={() => void send()}>
            <ArrowUp size={14} />
          </Button>
        </div>
      )}
      {isRefused && <div className="text-xs text-danger">{copy.pane.subagents.refused}</div>}
    </div>
  );
}
