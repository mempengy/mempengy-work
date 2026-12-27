import { Command as CommandPrimitive } from 'cmdk';
import { Search } from 'lucide-preact';
import { cn } from '@/lib/utils';
import type { ComponentProps } from 'preact';

/** A part's own props, plus Preact's `class`. */
type Props<Part> = Part & { class?: string };

/** Searchable, keyboard-navigable list (cmdk). Compose: Command > CommandInput + CommandList > CommandGroup > CommandItem. */
export const Command = ({ class: cls, ...props }: Props<ComponentProps<typeof CommandPrimitive>>) => (
  <CommandPrimitive {...props} className={cn('flex flex-col text-popover-foreground', cls)} />
);

export const CommandInput = ({ class: cls, ...props }: Props<ComponentProps<typeof CommandPrimitive.Input>>) => (
  <div class="relative mb-1">
    <Search size={13} class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
    <CommandPrimitive.Input
      {...props}
      className={cn('h-8 w-full rounded-md border bg-card px-2 pl-8 text-[13px] outline-none placeholder:text-muted-foreground/70', cls)}
    />
  </div>
);

export const CommandList = ({ class: cls, ...props }: Props<ComponentProps<typeof CommandPrimitive.List>>) => (
  <CommandPrimitive.List {...props} className={cn('max-h-72 overflow-y-auto', cls)} />
);

export const CommandEmpty = ({ class: cls, ...props }: Props<ComponentProps<typeof CommandPrimitive.Empty>>) => (
  <CommandPrimitive.Empty {...props} className={cn('px-2 py-2 text-xs text-muted-foreground', cls)} />
);

export const CommandGroup = ({ class: cls, ...props }: Props<ComponentProps<typeof CommandPrimitive.Group>>) => (
  <CommandPrimitive.Group
    {...props}
    className={cn(
      '[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-muted-foreground',
      cls
    )}
  />
);

export const CommandItem = ({ class: cls, ...props }: Props<ComponentProps<typeof CommandPrimitive.Item>>) => (
  <CommandPrimitive.Item
    {...props}
    className={cn(
      'flex w-full cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none data-[disabled=true]:opacity-50 data-[selected=true]:bg-accent',
      cls
    )}
  />
);

export const CommandSeparator = ({ class: cls, ...props }: Props<ComponentProps<typeof CommandPrimitive.Separator>>) => (
  <CommandPrimitive.Separator {...props} className={cn('my-1 h-px bg-border', cls)} />
);
