import type { ComponentProps } from 'react';
import * as RadixTabs from '@radix-ui/react-tabs';
import { cn } from '@/lib/utils';

export const Tabs = RadixTabs.Root;

export function TabsList({ className: cls, className, ...props }: ComponentProps<typeof RadixTabs.List> & { className?: string }) {
  return (
    <RadixTabs.List {...props} className={cn('inline-flex h-9 items-center justify-center rounded-lg bg-muted p-1 text-muted-foreground', cls, className)} />
  );
}

export function TabsTrigger({ className: cls, className, ...props }: ComponentProps<typeof RadixTabs.Trigger> & { className?: string }) {
  return (
    <RadixTabs.Trigger
      {...props}
      className={cn(
        'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md px-3 py-1 text-[13px] font-medium transition-colors focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-card',
        cls,
        className
      )}
    />
  );
}

export function TabsContent({ className: cls, className, ...props }: ComponentProps<typeof RadixTabs.Content> & { className?: string }) {
  return <RadixTabs.Content {...props} className={cn('mt-2 focus-visible:outline-none', cls, className)} />;
}
