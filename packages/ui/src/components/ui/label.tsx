import type { JSX } from 'react';
import { cn } from '@/lib/utils';

export function Label({ className: cls, className, ...props }: JSX.IntrinsicElements['label']) {
  return <label {...props} className={cn('block text-xs font-medium text-muted-foreground', cls as string, className as string)} />;
}
