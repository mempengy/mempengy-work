import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export const Popover = RadixPopover.Root;
export const PopoverTrigger = RadixPopover.Trigger;
export const PopoverAnchor = RadixPopover.Anchor;

export function PopoverContent({
  children,
  className: cls,
  align = 'start',
  side,
  avoidCollisions,
  onOpenAutoFocus,
  onInteractOutside,
  collisionPadding,
  collisionBoundary
}: {
  children: ReactNode;
  className?: string;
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
    <RadixPopover.Portal>
      <RadixPopover.Content
        align={align}
        side={side}
        avoidCollisions={avoidCollisions}
        sideOffset={6}
        collisionPadding={collisionPadding}
        {...(collisionBoundary ? ({ collisionBoundary } as object) : {})}
        {...(onOpenAutoFocus ? ({ onOpenAutoFocus } as object) : {})}
        {...(onInteractOutside ? ({ onInteractOutside } as object) : {})}
        className={cn(
          'popover-motion z-50 w-72 origin-[var(--radix-popover-content-transform-origin)] rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-popover outline-none',
          cls
        )}
      >
        {children}
      </RadixPopover.Content>
    </RadixPopover.Portal>
  );
}
