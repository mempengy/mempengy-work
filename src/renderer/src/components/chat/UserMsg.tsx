import { useState } from 'preact/hooks'
import { Check, Copy, GitFork, RotateCcw } from 'lucide-preact'
import type { Attachment } from '@/attachments'
import { splitQuotes } from '@/quotes'
import { cn } from '@/lib/utils'
import { Tip } from '../ui/tooltip'
import { useEnter } from './enter'
import { Thumb, AttachChip } from './Attachments'
import { Button } from '../ui/button'

function when(at: number) {
  const m = Math.floor((Date.now() - at) / 60000)
  if (m < 1) return 'Just now'
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = new Date(at)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })}, ${time}`
}

export function UserMsg({ id, text, attachments, at, onRewind, onFork, busy, sideChatIndex }: { id: number; text: string; attachments?: Attachment[]; at?: number; onRewind?: () => void; onFork?: () => void; busy?: boolean; sideChatIndex: number }) {
  const { quotes: qs, question } = splitQuotes(text)
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }, () => {})
  }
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
      {question && <div class="select-text whitespace-pre-wrap rounded-xl rounded-br-md bg-accent px-3.5 py-2.5 leading-relaxed">{question}</div>}
      <div class="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100">
          {at !== undefined && <span class="mr-1 text-xs text-muted-foreground" title={new Date(at).toLocaleString()}>{when(at)}</span>}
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
          <Tip label={copied ? 'Copied' : 'Copy'}>
            <Button variant="ghost" size="xs" aria-label="Copy message" onClick={copy}>
              {copied ? <Check size={11} /> : <Copy size={11} />}
            </Button>
          </Tip>
        </div>
    </div>
  )
}
