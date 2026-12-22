import type { JSX } from 'preact';
import { cn } from '@/lib/utils';

export function Checkbox({ class: cls, className, ...props }: Omit<JSX.IntrinsicElements['input'], 'type' | 'role'>) {
  return <input {...props} type="checkbox" class={cn('size-3.5 shrink-0 rounded-sm accent-primary disabled:opacity-50', cls as string, className as string)} />;
}
