import { CornerDownRight, GitFork, RotateCcw } from 'lucide-preact'
import type { Attachment } from '@/attachments'
import { splitQuotes } from '@/quotes'
import { cn } from '@/lib/utils'
import { Tip } from '../ui/tooltip'
import { useEnter } from './enter'
import { Thumb, AttachChip } from './Attachments'
import { Button } from '../ui/button'
import { CopyButton, MsgTime } from './msg-actions'
import { MentionText } from '../../huddle/components/MentionText'

export function UserMsg({ id, text, attachments, at, replyTo, onRewind, onFork, busy, sideChatIndex }: { id: number; text: string; attachments?: Attachment[]; at?: number; replyTo?: string; onRewind?: () => void; onFork?: () => void; busy?: boolean; sideChatIndex: number }) {
  const { quotes: qs, question } = splitQuotes(text)
  return (
    <div data-side-chat-index={sideChatIndex} data-side-chat-label={`User message ${sideChatIndex + 1}`} class={cn(useEnter(id), 'group/msg ml-auto mt-8 flex max-w-[80%] flex-col items-end gap-1.5')}>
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
      {replyTo && <div class="flex items-center gap-1 text-[11px] text-muted-foreground"><CornerDownRight size={11} class="shrink-0" />Reply to <span class="font-medium text-foreground/80">{replyTo}</span></div>}
      {question && <div class="select-text whitespace-pre-wrap rounded-2xl bg-accent px-4 py-2.5 leading-relaxed"><MentionText text={question} /></div>}
      <div class="flex translate-y-0.5 items-center gap-0.5 opacity-0 transition-[opacity,transform] duration-200 ease-[var(--ease)] group-hover/msg:translate-y-0 group-hover/msg:opacity-100 focus-within:translate-y-0 focus-within:opacity-100">
          <MsgTime at={at} />
          {onRewind && (
            <Tip label="Rewind & edit">
              <Button
                variant="ghost"
                size="xs"
                disabled={busy}
                aria-label="Rewind and edit"
                onClick={onRewind}
              >
                <RotateCcw size={11} /> Rewind
              </Button>
            </Tip>
          )}
          {onFork && (
            <Tip label="Fork & edit from here">
              <Button
                variant="ghost"
                size="xs"
                disabled={busy}
                aria-label="Fork and edit from here"
                onClick={onFork}
              >
                <GitFork size={11} /> Fork
              </Button>
            </Tip>
          )}
          <CopyButton text={text} />
        </div>
    </div>
  )
}
