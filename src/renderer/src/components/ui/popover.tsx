import * as RadixPopover from '@radix-ui/react-popover';
import type { ComponentChildren } from 'preact';
import { cn } from '@/lib/utils';
import { UNMOUNT_ON_CLOSE } from './motion';

export const Popover = RadixPopover.Root;
export const PopoverTrigger = RadixPopover.Trigger;
export const PopoverAnchor = RadixPopover.Anchor;

export function PopoverContent({
  children,
  class: cls,
  align = 'start',
  side,
  avoidCollisions,
  onOpenAutoFocus,
  onInteractOutside,
  collisionPadding,
  collisionBoundary
}: {
  children: ComponentChildren;
  class?: string;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom' | 'left' | 'right';
  /** False keeps the side asked for, however little room it has. */
  avoidCollisions?: boolean;
  onOpenAutoFocus?: (e: Event) => void;
  onInteractOutside?: (e: Event) => void;
  collisionPadding?: number;
  /** The element to stay within, in place of the window. */
  collisionBoundary?: Element | null;
}) {
  return (
    <RadixPopover.Portal forceMount>
      <RadixPopover.Content
        forceMount={UNMOUNT_ON_CLOSE}
        align={align}
        side={side}
        avoidCollisions={avoidCollisions}
        sideOffset={6}
        collisionPadding={collisionPadding}
        {...(collisionBoundary ? ({ collisionBoundary } as object) : {})}
        {...(onOpenAutoFocus ? ({ onOpenAutoFocus } as object) : {})}
        {...(onInteractOutside ? ({ onInteractOutside } as object) : {})}
        class={cn(
          'popover-motion z-50 w-72 origin-[var(--radix-popover-content-transform-origin)] rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-popover outline-none',
          cls
        )}
      >
        {children}
      </RadixPopover.Content>
    </RadixPopover.Portal>
  );
}
