import * as P from '@radix-ui/react-popover';
import type { ComponentChildren } from 'preact';
import { cn } from '@/lib/utils';
import { UNMOUNT_ON_CLOSE } from './motion';

export const Popover = P.Root;
export const PopoverTrigger = P.Trigger;

export function PopoverContent({
  children,
  class: cls,
  align = 'start',
  side,
  onOpenAutoFocus,
  onInteractOutside,
  collisionPadding
}: {
  children: ComponentChildren;
  class?: string;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom';
  onOpenAutoFocus?: (e: Event) => void;
  onInteractOutside?: (e: Event) => void;
  collisionPadding?: number;
}) {
  return (
    <P.Portal forceMount>
      <P.Content
        forceMount={UNMOUNT_ON_CLOSE}
        align={align}
        side={side}
        sideOffset={6}
        collisionPadding={collisionPadding}
        {...(onOpenAutoFocus ? ({ onOpenAutoFocus } as object) : {})}
        {...(onInteractOutside ? ({ onInteractOutside } as object) : {})}
        class={cn(
          'popover-motion z-50 w-72 origin-[var(--radix-popover-content-transform-origin)] rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-popover outline-none',
          cls
        )}
      >
        {children}
      </P.Content>
    </P.Portal>
  );
}
