import type { JSX } from 'react';
import { cn } from '@/lib/utils';

/** A styled native select: keeps OS keyboard and accessibility behaviour. */
export function Select({ className: cls, className, ...props }: JSX.IntrinsicElements['select']) {
  return (
    <select
      {...props}
      className={cn(
        'h-9 w-full rounded-md border bg-card px-2.5 text-[13px] outline-none transition-colors focus:border-foreground/30 dark:focus:border-highlight/25 disabled:opacity-50',
        cls as string,
        className as string
      )}
    />
  );
}
