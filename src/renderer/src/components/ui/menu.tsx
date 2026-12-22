import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import type { ComponentChildren } from 'preact';
import { ChevronRight } from 'lucide-preact';
import { useEffect, useRef } from 'preact/hooks';
import { cn } from '@/lib/utils';
import { UNMOUNT_ON_CLOSE } from './motion';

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
  class: cls,
  align = 'start',
  side,
  onOpenAutoFocus
}: {
  onExited?: () => void;
  children: ComponentChildren;
  class?: string;
  align?: 'start' | 'end';
  side?: 'top' | 'bottom';
  onOpenAutoFocus?: (e: Event) => void;
}) {
  return (
    <RadixMenu.Portal forceMount>
      <RadixMenu.Content
        forceMount={UNMOUNT_ON_CLOSE}
        align={align}
        side={side}
        sideOffset={6}
        {...(onOpenAutoFocus ? ({ onOpenAutoFocus } as object) : {})}
        class={cn(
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
  class: cls
}: {
  children: ComponentChildren;
  onSelect?: () => void;
  disabled?: boolean;
  class?: string;
}) {
  return (
    <RadixMenu.Item
      disabled={disabled}
      onSelect={onSelect}
      class={cn(
        'flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] outline-none data-[highlighted]:bg-accent data-[disabled]:opacity-50',
        cls
      )}
    >
      {children}
    </RadixMenu.Item>
  );
}

export const MenuLabel = ({ children }: { children: ComponentChildren }) => (
  <RadixMenu.Label class="px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{children}</RadixMenu.Label>
);
export const MenuSeparator = () => <RadixMenu.Separator class="my-1 h-px bg-border" />;

/** A second-level menu that opens from a MenuSubTrigger inside MenuContent. */
export const MenuSub = RadixMenu.Sub;
export const MenuSubContent = (props: { children: ComponentChildren; class?: string }) => (
  <RadixMenu.Portal forceMount>
    <RadixMenu.SubContent
      forceMount={UNMOUNT_ON_CLOSE}
      sideOffset={4}
      class={cn('popover-motion z-50 min-w-32 rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-popover', props.class)}
    >
      {props.children}
    </RadixMenu.SubContent>
  </RadixMenu.Portal>
);
export function MenuSubTrigger({ children, onClick }: { children: ComponentChildren; onClick?: () => void }) {
  return (
    <RadixMenu.SubTrigger
      onClick={onClick}
      class="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] outline-none data-[state=open]:bg-accent data-[highlighted]:bg-accent"
    >
      {children} <ChevronRight size={12} class="ml-auto text-muted-foreground" />
    </RadixMenu.SubTrigger>
  );
}
