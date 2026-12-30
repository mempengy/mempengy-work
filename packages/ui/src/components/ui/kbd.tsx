import type { JSX } from 'react';
import { cn } from '@/lib/utils';

/** A key cap: a shortcut shown beside the control it runs. */
export function Kbd({ className: cls, className, ...props }: JSX.IntrinsicElements['kbd']) {
  return (
    <kbd
      {...props}
      className={cn(
        'inline-flex h-4 min-w-4 items-center justify-center rounded border border-b-2 bg-background px-1 font-mono text-[10px] leading-none text-muted-foreground',
        cls as string,
        className as string
      )}
    />
  );
}
