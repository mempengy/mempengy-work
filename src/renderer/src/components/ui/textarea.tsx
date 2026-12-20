import type { JSX } from 'preact'
import { cn } from '@/lib/utils'

export function Textarea({ class: cls, className, ...props }: JSX.IntrinsicElements['textarea']) {
  return (
    <textarea
      {...props}
      class={cn('w-full resize-y rounded-md border bg-card px-3 py-2 text-[13px] leading-relaxed outline-none transition-shadow placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring disabled:opacity-50', cls as string, className as string)}
    />
  )
}
