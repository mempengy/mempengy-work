import { cn } from '@/lib/utils';

export function Separator({ class: cls, orientation = 'horizontal' }: { class?: string; orientation?: 'horizontal' | 'vertical' }) {
  return (
    <div role="separator" aria-orientation={orientation} class={cn('shrink-0 bg-border', orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px', cls)} />
  );
}
