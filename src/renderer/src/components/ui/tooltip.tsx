import * as RadixTooltip from '@radix-ui/react-tooltip';
import type { ComponentChildren, ComponentProps } from 'preact';
import { useState } from 'preact/hooks';
import { UNMOUNT_ON_CLOSE } from './motion';

export function Tip({ label, side, children }: { label: string; side?: 'top' | 'bottom' | 'left' | 'right'; children: ComponentChildren }) {
  // Controlled on purpose. Uncontrolled, Radix announces "tooltip.open" from an effect that runs after this tooltip's own
  // content has subscribed to it under Preact, so every tooltip closed itself a frame after opening.
  const [open, setOpen] = useState(false);

  return (
    <RadixTooltip.Provider delayDuration={300}>
      <RadixTooltip.Root open={open} onOpenChange={setOpen}>
        <RadixTooltip.Trigger asChild>{children as ComponentProps<typeof RadixTooltip.Trigger>['children']}</RadixTooltip.Trigger>
        <RadixTooltip.Portal forceMount>
          <RadixTooltip.Content
            forceMount={UNMOUNT_ON_CLOSE}
            side={side}
            sideOffset={10}
            class="popover-motion z-50 rounded-md bg-foreground px-2 py-1 text-xs text-background shadow-md"
          >
            {label}
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  );
}
