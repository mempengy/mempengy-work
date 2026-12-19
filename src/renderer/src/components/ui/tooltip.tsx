import * as T from '@radix-ui/react-tooltip'
import type { ComponentChildren } from 'preact'

export function Tip({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <T.Provider delayDuration={300}>
      <T.Root>
        <T.Trigger asChild>{children as any}</T.Trigger>
        <T.Portal>
          <T.Content
            sideOffset={6}
            class="z-50 rounded-md bg-foreground px-2 py-1 text-xs text-background shadow-md"
          >
            {label}
          </T.Content>
        </T.Portal>
      </T.Root>
    </T.Provider>
  )
}
