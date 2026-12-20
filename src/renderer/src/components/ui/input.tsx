import type { JSX } from 'preact'
import { cn } from '@/lib/utils'

export function Input({ class: cls, className, ...props }: JSX.IntrinsicElements['input']) {
  return (
    <input
      {...props}
      class={cn('h-9 w-full rounded-md border bg-card px-3 text-[13px] outline-none transition-shadow placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring disabled:opacity-50', cls as string, className as string)}
    />
  )
}
