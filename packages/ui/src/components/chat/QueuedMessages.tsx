import { askedComment } from '@mempengy/shared/comment-asks';
import { X } from 'lucide-react';
import { clearQueued, resumeQueue, sendNow, unqueue } from '@/agent';
import { Button } from '../ui/button';
import { copy } from '@mempengy/themes/active';
import type { Queue } from '@mempengy/shared/queue';
import { usePaneThreadId } from '@/pane-context';

/** Messages typed while the agent works, waiting their turn. */
export function QueuedMessages({ queue, busy }: { queue: Queue; busy: boolean }) {
  const threadId = usePaneThreadId();

  return (
    <div className="space-y-1 border-b px-3 py-2">
      <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        <span>{queue.paused ? copy.chat.queue.paused(queue.items.length) : copy.chat.queue.queued(queue.items.length)}</span>
        <span className="ml-auto flex gap-1 normal-case tracking-normal">
          {queue.paused && (
            <button className="rounded-md px-1.5 py-0.5 text-primary hover:bg-primary/10" onClick={() => void resumeQueue(threadId)}>
              {copy.chat.queue.resume}
            </button>
          )}
          <button className="rounded-md px-1.5 py-0.5 hover:bg-accent" onClick={() => void clearQueued(threadId)}>
            {copy.chat.queue.clear}
          </button>
        </span>
      </div>
      {queue.items.map((queued, i) => (
        <div key={queued.id} className="enter-soft flex items-center gap-2 rounded-md bg-muted/60 py-1 pl-2.5 pr-1 text-xs">
          <span className="w-3 shrink-0 text-muted-foreground">{i + 1}</span>
          <span className="min-w-0 flex-1 truncate">
            {askedComment(queued.text) !== null
              ? copy.editor.comments.chatLabel('')
              : queued.text || queued.attachments.map((attachment) => attachment.name).join(', ')}
          </span>
          {queued.attachments.length > 0 && queued.text && (
            <span className="shrink-0 text-muted-foreground">{copy.chat.queue.files(queued.attachments.length)}</span>
          )}
          <button
            className="shrink-0 rounded-md px-1.5 py-0.5 text-primary hover:bg-primary/10"
            title={busy ? copy.chat.queue.sendNowTitle : copy.chat.queue.sendTitle}
            onClick={() => void sendNow(threadId, queued.id)}
          >
            {copy.chat.queue.sendNow}
          </button>
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-foreground shrink-0"
            aria-label={copy.chat.queue.remove}
            onClick={() => void unqueue(threadId, queued.id)}
          >
            <X size={12} />
          </Button>
        </div>
      ))}
    </div>
  );
}
