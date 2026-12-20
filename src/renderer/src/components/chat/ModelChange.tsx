import { Sparkles } from 'lucide-preact'
import { providerLabel } from '@/state'
import type { Block } from '../../../../shared/transcript'
import { cn } from '@/lib/utils'
import { useEnter } from './enter'

export function modelName(id: string) {
  const i = id.indexOf(':')
  return i < 0 ? id : `${providerLabel(id.slice(0, i))} · ${id.slice(i + 1)}`
}

export function ModelChange({ b }: { b: Extract<Block, { kind: 'model_change' }> }) {
  return (
    <div class={cn(useEnter(b.id, 'enter-soft'), 'flex items-center gap-2 py-1 text-[11px] text-muted-foreground')} role="note">
      <span class="h-px flex-1 bg-border" />
      <span class="flex items-center gap-1.5 text-center">
        <Sparkles size={12} class="shrink-0" />
        <span>Model changed from <span class="font-medium text-foreground">{modelName(b.from)}</span> to <span class="font-medium text-foreground">{modelName(b.to)}</span></span>
      </span>
      <span class="h-px flex-1 bg-border" />
    </div>
  )
}
