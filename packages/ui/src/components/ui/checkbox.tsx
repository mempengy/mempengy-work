import type { JSX } from 'react';
import { cn } from '@/lib/utils';

export function Checkbox({ className: cls, className, ...props }: Omit<JSX.IntrinsicElements['input'], 'type' | 'role'>) {
  return (
    <input
      {...props}
      type="checkbox"
      className={cn(
        'ui-checkbox size-3.5 shrink-0 cursor-pointer appearance-none rounded-[4px] border border-input bg-card bg-center bg-no-repeat transition-[background-color,border-color,box-shadow] duration-150 checked:border-primary checked:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
        cls as string,
        className as string
      )}
    />
  );
}
