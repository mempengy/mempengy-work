import type { JSX } from 'react';
import { cn } from '@/lib/utils';

export function Input({ className: cls, className, ...props }: JSX.IntrinsicElements['input']) {
  return (
    <input
      {...props}
      className={cn(
        'h-9 w-full rounded-md border bg-card px-3 text-[13px] caret-primary outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-foreground/30 dark:focus:border-highlight/25 disabled:opacity-50',
        cls as string,
        className as string
      )}
    />
  );
}
