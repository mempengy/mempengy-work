import { ChevronRight, Loader2 } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { Block } from '../../../../shared/transcript'
import { cn } from '@/lib/utils'
import { FadeText } from '../Markdown'
import { Separator } from '../ui/separator'
import { Caret, Collapse } from '../ui/motion'
import { useEnter } from './enter'
import { useElapsed } from './use-elapsed'

export function CompactNote({ b }: { b: Extract<Block, { kind: 'compacted' }> }) {
  const [open, setOpen] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const enter = useEnter(b.id)
  const streaming = !!b.streaming
  const secs = useElapsed(b.startedAt, streaming)
  const hasSummary = !!b.summary?.trim()

  useEffect(() => {
    if (!streaming || !open) return
    const t = setInterval(() => body.current && (body.current.scrollTop = body.current.scrollHeight), 120)
    return () => clearInterval(t)
  }, [streaming, open])

  return (
    <div class={enter}>
      <div class="flex items-center gap-3 py-1 text-xs text-muted-foreground">
        <Separator class="flex-1" />
        <button
          type="button"
          disabled={!hasSummary}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          title={
            streaming
              ? "Summarizing older messages so the conversation fits the model's context window."
              : "Older messages were summarized so the conversation fits the model's context window. The full history is still here."
          }
          class="flex items-center gap-1.5 transition-colors enabled:hover:text-foreground"
        >
          {streaming && <Loader2 size={12} class="shrink-0 animate-spin text-primary" />}
          {streaming ? <span class="shimmer font-medium">Summarizing our conversation</span> : <span>Earlier messages summarized</span>}
          {streaming && secs >= 1 && <span class="tabular-nums text-muted-foreground/70">{secs}s</span>}
          {hasSummary && <ChevronRight size={11} class={cn('transition-transform duration-200', open && 'rotate-90')} />}
        </button>
        <Separator class="flex-1" />
      </div>
      {hasSummary && (
        <Collapse open={open}>
          <div ref={body} class="mb-1 max-h-56 select-text overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            {streaming ? (
              <>
                <FadeText text={b.summary!} streaming />
                <Caret />
              </>
            ) : (
              b.summary
            )}
          </div>
        </Collapse>
      )}
    </div>
  )
}
