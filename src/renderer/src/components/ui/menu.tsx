import * as D from '@radix-ui/react-dropdown-menu'
import type { ComponentChildren } from 'preact'
import { ChevronRight } from 'lucide-preact'
import { cn } from '@/lib/utils'

export const Menu = D.Root
export const MenuTrigger = D.Trigger

export function MenuContent({ children, class: cls, align = 'start', side, onOpenAutoFocus }: { children: ComponentChildren; class?: string; align?: 'start' | 'end'; side?: 'top' | 'bottom'; onOpenAutoFocus?: (e: Event) => void }) {
  return (
    <D.Portal>
      <D.Content
        align={align}
        side={side}
        sideOffset={6}
        {...(onOpenAutoFocus ? ({ onOpenAutoFocus } as any) : {})}
        class={cn('z-50 min-w-56 origin-[var(--radix-dropdown-menu-content-transform-origin)] rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg data-[state=open]:animate-[fade-up_0.18s_var(--ease)]', cls)}
      >
        {children}
      </D.Content>
    </D.Portal>
  )
}

export function MenuItem({ children, onSelect, disabled, class: cls }: { children: ComponentChildren; onSelect?: () => void; disabled?: boolean; class?: string }) {
  return (
    <D.Item
      disabled={disabled}
      onSelect={onSelect}
      class={cn('flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-[13px] outline-none data-[highlighted]:bg-accent data-[disabled]:opacity-50', cls)}
    >
      {children}
    </D.Item>
  )
}

export const MenuLabel = ({ children }: { children: ComponentChildren }) => (
  <D.Label class="px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{children}</D.Label>
)
export const MenuSeparator = () => <D.Separator class="my-1 h-px bg-border" />

/** A second-level menu that opens from a MenuSubTrigger inside MenuContent. */
export const MenuSub = D.Sub
export const MenuSubContent = (props: { children: ComponentChildren; class?: string }) => (
  <D.Portal>
    <D.SubContent
      sideOffset={4}
      class={cn('z-50 min-w-32 rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg', props.class)}
    >
      {props.children}
    </D.SubContent>
  </D.Portal>
)
export function MenuSubTrigger({ children, onClick }: { children: ComponentChildren; onClick?: () => void }) {
  return (
    <D.SubTrigger
      onClick={(event) => {
        // Submenu content is portaled, but its click events still bubble through
        // the component tree. Only treat a direct trigger click as model selection.
        if (event.currentTarget.contains(event.target as Node)) onClick?.()
      }}
      class="flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-[13px] outline-none data-[state=open]:bg-accent data-[highlighted]:bg-accent"
    >
      {children} <ChevronRight size={12} class="ml-auto text-muted-foreground" />
    </D.SubTrigger>
  )
}
