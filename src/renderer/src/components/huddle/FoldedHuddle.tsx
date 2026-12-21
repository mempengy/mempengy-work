import { useState } from 'preact/hooks'
import type { ComponentChildren } from 'preact'
import { ChevronDown } from 'lucide-preact'
import { cn } from '@/lib/utils'

/**
 * An ended huddle in the chat: one row with its goal and how many messages it had, closed by default. Opening it shows the
 * members' posts and the facilitator's messages as they were. `body` is only called when it is open.
 */
export function FoldedHuddle({ goal, messages, body }: { goal: string; messages: number; body: () => ComponentChildren }) {
  const [open, setOpen] = useState(false)
  return (
    <div class="my-1">
      <button
        type="button"
        aria-expanded={open}
        class="group flex w-full items-center gap-2 rounded-lg border bg-card/60 px-3 py-2 text-left text-sm transition-colors hover:bg-accent/50"
        onClick={() => setOpen((o) => !o)}
      >
        <span class="font-medium text-foreground">Huddle{goal ? ` · ${goal}` : ''}</span>
        <span class="ml-auto shrink-0 text-xs text-muted-foreground">{messages} message{messages === 1 ? '' : 's'} · ended</span>
        <ChevronDown size={14} class={cn('shrink-0 text-muted-foreground transition-transform duration-200', open && 'rotate-180')} />
      </button>
      {open && <div class="mt-2 space-y-3 border-l-2 border-border pl-3">{body()}</div>}
    </div>
  )
}
