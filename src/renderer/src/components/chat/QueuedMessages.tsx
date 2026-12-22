import { X } from 'lucide-preact';
import { clearQueued, resumeQueue, sendNow, unqueue } from '@/agent';
import { Button } from '../ui/button';
import { copy } from '../../../../themes/active';
import type { Queue } from '../../../../shared/queue';

/** Messages typed while the agent works, waiting their turn. */
export function QueuedMessages({ queue, busy, onSend }: { queue: Queue; busy: boolean; onSend: () => void }) {
  return (
    <div class="space-y-1 border-b px-3 py-2">
      <div class="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        <span>{queue.paused ? copy.chat.queue.paused(queue.items.length) : copy.chat.queue.queued(queue.items.length)}</span>
        <span class="ml-auto flex gap-1 normal-case tracking-normal">
          {queue.paused && (
            <button class="rounded-md px-1.5 py-0.5 text-primary hover:bg-primary/10" onClick={resumeQueue}>
              {copy.chat.queue.resume}
            </button>
          )}
          <button class="rounded-md px-1.5 py-0.5 hover:bg-accent" onClick={clearQueued}>
            {copy.chat.queue.clear}
          </button>
        </span>
      </div>
      {queue.items.map((m, i) => (
        <div key={m.id} class="enter-soft flex items-center gap-2 rounded-md bg-muted/60 py-1 pl-2.5 pr-1 text-xs">
          <span class="w-3 shrink-0 text-muted-foreground">{i + 1}</span>
          <span class="min-w-0 flex-1 truncate">{m.text || m.attachments.map((a) => a.name).join(', ')}</span>
          {m.attachments.length > 0 && m.text && <span class="shrink-0 text-muted-foreground">{copy.chat.queue.files(m.attachments.length)}</span>}
          <button
            class="shrink-0 rounded-md px-1.5 py-0.5 text-primary hover:bg-primary/10"
            title={busy ? copy.chat.queue.sendNowTitle : copy.chat.queue.sendTitle}
            onClick={() => {
              onSend();

              return void sendNow(m.id);
            }}
          >
            {copy.chat.queue.sendNow}
          </button>
          <Button variant="ghost" size="icon-xs" class="text-foreground shrink-0" aria-label={copy.chat.queue.remove} onClick={() => void unqueue(m.id)}>
            <X size={12} />
          </Button>
        </div>
      ))}
    </div>
  );
}
