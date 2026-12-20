import { ChevronRight } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { cn } from '@/lib/utils'
import { FadeText } from '../Markdown'
import { Caret, Collapse } from '../ui/motion'
import { useEnter } from './enter'

/** Streaming text, folded away unless the user opens it. The words fade in as they arrive. */
export function Stream({ text, streaming, label, doneLabel, meta, id, children }: { text: string; streaming: boolean; label: string; doneLabel: string; meta?: string; id: number; children?: ComponentChildren }) {
  const [open, setOpen] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!streaming || !open) return
    const t = setInterval(() => body.current && (body.current.scrollTop = body.current.scrollHeight), 120) // follow the newest words as they are revealed
    return () => clearInterval(t)
  }, [streaming, open])
  return (
    <div class={useEnter(id)}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} class="group flex min-w-0 max-w-full items-center gap-1.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground">
        <ChevronRight size={12} class={cn('shrink-0 transition-transform duration-200', open && 'rotate-90')} />
        {streaming ? <span class="shimmer truncate font-medium">{label}</span> : <span class="truncate">{doneLabel}</span>}
        {meta && <span class="shrink-0 tabular-nums text-muted-foreground/70">{meta}</span>}
      </button>
      <Collapse open={open}>
        <div ref={body} class="mt-1.5 max-h-56 select-text overflow-y-auto whitespace-pre-wrap border-l-2 pl-3 text-xs leading-relaxed text-muted-foreground">
          <FadeText text={text} streaming={streaming} />
          {streaming && <Caret />}
        </div>
        {children}
      </Collapse>
    </div>
  )
}
