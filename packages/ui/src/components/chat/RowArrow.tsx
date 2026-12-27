import { ChevronDown } from 'lucide-preact';
import { cn } from '@/lib/utils';

/** At the end of every step that can be opened. It stays visible, so the row reads as one that opens. */
export function RowArrow({ open }: { open: boolean }) {
  return (
    <ChevronDown
      size={12}
      class={cn('shrink-0 opacity-40 transition-[opacity,transform] duration-300 ease-[var(--ease)] group-hover:opacity-70', !open && '-rotate-90')}
    />
  );
}
