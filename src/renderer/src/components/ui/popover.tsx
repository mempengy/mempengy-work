import * as P from '@radix-ui/react-popover'
import type { ComponentChildren } from 'preact'
import { cn } from '@/lib/utils'

export const Popover = P.Root
export const PopoverTrigger = P.Trigger

export function PopoverContent({ children, class: cls, align = 'start', side, onOpenAutoFocus, onInteractOutside, collisionPadding }: { children: ComponentChildren; class?: string; align?: 'start' | 'center' | 'end'; side?: 'top' | 'bottom'; onOpenAutoFocus?: (e: Event) => void; onInteractOutside?: (e: Event) => void; collisionPadding?: number }) {
  return (
    <P.Portal>
      <P.Content
        align={align}
        side={side}
        sideOffset={6}
        collisionPadding={collisionPadding}
        {...(onOpenAutoFocus ? ({ onOpenAutoFocus } as any) : {})}
        {...(onInteractOutside ? ({ onInteractOutside } as any) : {})}
        class={cn('z-50 w-72 origin-[var(--radix-popover-content-transform-origin)] rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-popover outline-none data-[state=open]:animate-[fade-up_0.18s_var(--ease)]', cls)}
      >
        {children}
      </P.Content>
    </P.Portal>
  )
}
