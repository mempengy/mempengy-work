import type { JSX } from 'preact';
import { cn } from '@/lib/utils';

export function Label({ class: cls, className, ...props }: JSX.IntrinsicElements['label']) {
  return <label {...props} class={cn('block text-xs font-medium text-muted-foreground', cls as string, className as string)} />;
}
