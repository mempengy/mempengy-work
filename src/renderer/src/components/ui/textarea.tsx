import type { JSX } from 'preact';
import { cn } from '@/lib/utils';

export function Textarea({ class: cls, className, ...props }: JSX.IntrinsicElements['textarea']) {
  return (
    <textarea
      {...props}
      class={cn(
        'w-full resize-y rounded-md border bg-card px-3 py-2 text-[13px] leading-relaxed caret-primary outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-foreground/30 dark:focus:border-highlight/25 disabled:opacity-50',
        cls as string,
        className as string
      )}
    />
  );
}
