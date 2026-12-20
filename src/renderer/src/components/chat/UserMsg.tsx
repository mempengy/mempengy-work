import { GitFork, RotateCcw } from 'lucide-preact'
import type { Attachment } from '@/attachments'
import { splitQuotes } from '@/quotes'
import { cn } from '@/lib/utils'
import { Tip } from '../ui/tooltip'
import { useEnter } from './enter'
import { Thumb, AttachChip } from './Attachments'

export function UserMsg({ id, text, attachments, onRewind, onFork, busy, sideChatIndex }: { id: number; text: string; attachments?: Attachment[]; onRewind?: () => void; onFork?: () => void; busy?: boolean; sideChatIndex: number }) {
  const { quotes: qs, question } = splitQuotes(text)
  return (
    <div data-side-chat-index={sideChatIndex} data-side-chat-label={`User message ${sideChatIndex + 1}`} class={cn(useEnter(id), 'group/msg ml-auto flex max-w-[80%] flex-col items-end gap-1.5')}>
      {attachments && attachments.length > 0 && (
        <div class="flex flex-wrap justify-end gap-1.5">
          {attachments.map((a) => (a.kind === 'image' ? <Thumb key={a.id} id={a.id} name={a.name} class="max-h-40 max-w-64 rounded-xl border" /> : <AttachChip key={a.id} a={a} />))}
        </div>
      )}
      {qs.map((q, i) => (
        <div key={i} class="max-w-full rounded-lg border-l-2 border-primary/50 bg-muted/60 px-2.5 py-1.5 text-xs text-muted-foreground">
          {q.from && <div class="mb-0.5 text-[11px] font-medium uppercase tracking-wide opacity-70">{q.from}</div>}
          <div class="line-clamp-4 select-text whitespace-pre-wrap">{q.text}</div>
        </div>
      ))}
      {question && <div class="select-text whitespace-pre-wrap rounded-xl rounded-br-md bg-accent px-3.5 py-2.5 leading-relaxed">{question}</div>}
      {(onRewind || onFork) && (
        <div class="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100">
          {onRewind && (
            <Tip label="Rewind & edit">
              <button
                type="button"
                disabled={busy}
                aria-label="Rewind and edit"
                class="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                onClick={onRewind}
              >
                <RotateCcw size={11} /> Rewind
              </button>
            </Tip>
          )}
          {onFork && (
            <Tip label="Fork & edit from here">
              <button
                type="button"
                disabled={busy}
                aria-label="Fork and edit from here"
                class="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                onClick={onFork}
              >
                <GitFork size={11} /> Fork
              </button>
            </Tip>
          )}
        </div>
      )}
    </div>
  )
}
