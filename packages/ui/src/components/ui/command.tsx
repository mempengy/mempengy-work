import { Command as CommandPrimitive } from 'cmdk';
import { Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { ComponentProps } from 'react';

/** Searchable, keyboard-navigable list (cmdk). Compose: Command > CommandInput + CommandList > CommandGroup > CommandItem. */
export const Command = ({ className, ...props }: ComponentProps<typeof CommandPrimitive>) => (
  <CommandPrimitive {...props} className={cn('flex flex-col text-popover-foreground', className)} />
);

export const CommandInput = ({ className, ...props }: ComponentProps<typeof CommandPrimitive.Input>) => (
  <div className="relative mb-1">
    <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
    <CommandPrimitive.Input
      {...props}
      className={cn('h-8 w-full rounded-md border bg-card px-2 pl-8 text-[13px] outline-none placeholder:text-muted-foreground/70', className)}
    />
  </div>
);

export const CommandList = ({ className, ...props }: ComponentProps<typeof CommandPrimitive.List>) => (
  <CommandPrimitive.List {...props} className={cn('max-h-72 overflow-y-auto', className)} />
);

export const CommandEmpty = ({ className, ...props }: ComponentProps<typeof CommandPrimitive.Empty>) => (
  <CommandPrimitive.Empty {...props} className={cn('px-2 py-2 text-xs text-muted-foreground', className)} />
);

export const CommandGroup = ({ className, ...props }: ComponentProps<typeof CommandPrimitive.Group>) => (
  <CommandPrimitive.Group
    {...props}
    className={cn(
      '[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-muted-foreground',
      className
    )}
  />
);

export const CommandItem = ({ className, ...props }: ComponentProps<typeof CommandPrimitive.Item>) => (
  <CommandPrimitive.Item
    {...props}
    className={cn(
      'flex w-full cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none data-[disabled=true]:opacity-50 data-[selected=true]:bg-accent',
      className
    )}
  />
);

export const CommandSeparator = ({ className, ...props }: ComponentProps<typeof CommandPrimitive.Separator>) => (
  <CommandPrimitive.Separator {...props} className={cn('my-1 h-px bg-border', className)} />
);
