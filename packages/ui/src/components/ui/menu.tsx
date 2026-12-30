import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';

/** Non-modal so opening a menu doesn't swallow the outside click that should dismiss an open popover. */
export function Menu(props: RadixMenu.DropdownMenuProps) {
  return <RadixMenu.Root modal={false} {...props} />;
}
export const MenuTrigger = RadixMenu.Trigger;

/** Calls `f` when unmounted. Inside menu content that is after the exit animation, not when `open` turns false. */
function OnUnmount({ f }: { f: () => void }) {
  const latest = useRef(f);
  latest.current = f;
  useEffect(() => () => latest.current(), []);

  return null;
}

export function MenuContent({
  onExited,
  children,
  className: cls,
  align = 'start',
  side,
  onOpenAutoFocus
}: {
  onExited?: () => void;
  children: ReactNode;
  className?: string;
  align?: 'start' | 'end';
  side?: 'top' | 'bottom';
  onOpenAutoFocus?: (e: Event) => void;
}) {
  return (
    <RadixMenu.Portal>
      <RadixMenu.Content
        align={align}
        side={side}
        sideOffset={6}
        {...(onOpenAutoFocus ? ({ onOpenAutoFocus } as object) : {})}
        className={cn(
          'popover-motion z-50 min-w-56 origin-[var(--radix-dropdown-menu-content-transform-origin)] rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-popover',
          cls
        )}
      >
        {onExited && <OnUnmount f={onExited} />}
        {children}
      </RadixMenu.Content>
    </RadixMenu.Portal>
  );
}

export function MenuItem({
  children,
  onSelect,
  disabled,
  className: cls
}: {
  children: ReactNode;
  onSelect?: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <RadixMenu.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cn(
        'flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] outline-none data-[highlighted]:bg-accent data-[disabled]:opacity-50',
        cls
      )}
    >
      {children}
    </RadixMenu.Item>
  );
}

export const MenuLabel = ({ children }: { children: ReactNode }) => (
  <RadixMenu.Label className="px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{children}</RadixMenu.Label>
);
export const MenuSeparator = () => <RadixMenu.Separator className="my-1 h-px bg-border" />;

/** A second-level menu that opens from a MenuSubTrigger inside MenuContent. */
export const MenuSub = RadixMenu.Sub;
export const MenuSubContent = (props: { children: ReactNode; className?: string }) => (
  <RadixMenu.Portal>
    <RadixMenu.SubContent
      sideOffset={4}
      className={cn('popover-motion z-50 min-w-32 rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-popover', props.className)}
    >
      {props.children}
    </RadixMenu.SubContent>
  </RadixMenu.Portal>
);
export function MenuSubTrigger({ children, onClick }: { children: ReactNode; onClick?: () => void }) {
  return (
    <RadixMenu.SubTrigger
      onClick={onClick}
      className="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] outline-none data-[state=open]:bg-accent data-[highlighted]:bg-accent"
    >
      {children} <ChevronRight size={12} className="ml-auto text-muted-foreground" />
    </RadixMenu.SubTrigger>
  );
}
