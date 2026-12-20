import { Trash2 } from 'lucide-preact'
import { type ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'

export const MARK: Record<string, string> = { anthropic: 'An', openai: 'AI', google: 'Gm', openrouter: 'OR', 'opencode-go': 'Go', opencode: 'Zn', ollama: 'Ol' }

export const field = 'h-9 w-full rounded-md border bg-card px-3 text-[13px] outline-none transition-shadow placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring disabled:opacity-50'

/** Radix closes the whole dialog on Esc; inside an inline editor Esc should only close the editor. */
export const escapeOnly = (fn: () => void) => (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    e.stopPropagation()
    fn()
  }
}

export const Dot = ({ on }: { on: boolean }) => <span class={cn('inline-block h-1.5 w-1.5 rounded-full', on ? 'bg-success' : 'bg-muted-foreground/40')} />

/** A card for one item in a list: avatar, title and status on the left, actions on the right, optional expanding body. */
export function Card({ avatar, title, status, on, actions, children }: { avatar: ComponentChildren; title: string; status: ComponentChildren; on: boolean; actions?: ComponentChildren; children?: ComponentChildren }) {
  return (
    <div class="rounded-lg border bg-card">
      <div class="flex items-center gap-3 px-3.5 py-3">
        <div class={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[12px] font-semibold', on ? 'bg-success/15 text-success' : 'bg-muted text-muted-foreground')}>{avatar}</div>
        <div class="min-w-0 flex-1">
          <div class="truncate text-[13px] font-medium">{title}</div>
          <div class="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Dot on={on} />
            {status}
          </div>
        </div>
        <div class="flex shrink-0 items-center gap-1">{actions}</div>
      </div>
      {children && <div class="border-t px-3.5 py-3">{children}</div>}
    </div>
  )
}

/** Remove with a second click, so one slip never deletes a key or connector. */
export function ConfirmRemove({ label, onConfirm, disabled }: { label: string; onConfirm: () => void; disabled?: boolean }) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 3000)
    return () => clearTimeout(t)
  }, [armed])
  return armed ? (
    <Button size="sm" variant="danger" onClick={() => (setArmed(false), onConfirm())} onBlur={() => setArmed(false)} autofocus>
      Confirm
    </Button>
  ) : (
    <Button size="icon" variant="ghost" disabled={disabled} onClick={() => setArmed(true)} aria-label={label} title={label}>
      <Trash2 size={14} />
    </Button>
  )
}

export const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export const Label = ({ text, hint, children }: { text: string; hint?: string; children: ComponentChildren }) => (
  <label class="grid gap-1 text-xs font-medium">
    <span>
      {text} {hint && <span class="font-normal text-muted-foreground">{hint}</span>}
    </span>
    {children}
  </label>
)

/** An on/off switch with proper semantics, for lists where each row can be turned on or off. */
export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} class={cn('relative h-5 w-9 shrink-0 rounded-full border transition-colors disabled:opacity-40', on ? 'border-primary bg-primary' : 'bg-muted')}>
      <span class={cn('absolute left-0.5 top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-transform duration-200 ease-[var(--ease)]', on && 'translate-x-4')} />
    </button>
  )
}

export const area = 'w-full resize-y rounded-md border bg-card px-3 py-2 text-[13px] leading-relaxed outline-none transition-shadow placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring'
