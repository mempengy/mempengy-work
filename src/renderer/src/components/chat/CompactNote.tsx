import { ChevronRight } from 'lucide-preact'
import { useState } from 'preact/hooks'
import type { Block } from '../../../../shared/transcript'
import { cn } from '@/lib/utils'
import { Separator } from '../ui/separator'
import { Collapse } from '../ui/motion'
import { useEnter } from './enter'
import { Stream } from './Stream'

export function CompactNote({ b }: { b: Extract<Block, { kind: 'compacted' }> }) {
  const [open, setOpen] = useState(false)
  const enter = useEnter(b.id)
  if (b.streaming) return <Stream id={b.id} text={b.summary ?? ''} streaming label="Summarizing our conversation" doneLabel="Earlier messages summarized" />
  return (
    <div class={enter}>
      <div class="flex items-center gap-3 py-1 text-xs text-muted-foreground">
        <Separator class="flex-1" />
        <button
          type="button"
          disabled={!b.summary}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          title="Older messages were summarized so the conversation fits the model's context window. The full history is still here."
          class="flex items-center gap-1 transition-colors enabled:hover:text-foreground"
        >
          Earlier messages summarized
          {b.summary && <ChevronRight size={11} class={cn('transition-transform duration-200', open && 'rotate-90')} />}
        </button>
        <Separator class="flex-1" />
      </div>
      {b.summary && (
        <Collapse open={open}>
          <div class="mb-1 max-h-56 select-text overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground">{b.summary}</div>
        </Collapse>
      )}
    </div>
  )
}
