import { ArrowDown } from 'lucide-preact';
import { cn } from '@/lib/utils';
import { copy } from '../../../../themes/active';

/** Floats above the composer while the newest message is out of sight. With a `label`, it says what is down there. */
export function JumpToLatest({ atBottom, label, onJump }: { atBottom: boolean; label?: string; onJump: () => void }) {
  return (
    <div
      class={cn(
        'pointer-events-none absolute inset-x-0 -top-11 z-10 flex justify-center transition-[opacity,transform] duration-200 ease-[var(--ease)]',
        !atBottom ? 'translate-y-0 scale-100 opacity-100' : 'translate-y-2 scale-90 opacity-0'
      )}
    >
      <button
        type="button"
        tabIndex={!atBottom ? 0 : -1}
        aria-label={label ?? copy.chat.list.jumpToLatest}
        onClick={onJump}
        class={cn(
          'flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-full border bg-card/90 text-xs font-medium text-muted-foreground shadow-popover backdrop-blur-md transition-colors hover:bg-accent hover:text-foreground',
          label && 'px-3',
          !atBottom && 'pointer-events-auto'
        )}
      >
        {label}
        <ArrowDown size={14} />
      </button>
    </div>
  );
}
