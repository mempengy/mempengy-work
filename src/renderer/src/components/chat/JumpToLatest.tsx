import { ArrowDown } from 'lucide-preact';
import { cn } from '@/lib/utils';
import { copy } from '../../../../themes/active';

/** Floats above the composer while the newest message is out of sight. */
export function JumpToLatest({ atBottom, onJump }: { atBottom: boolean; onJump: () => void }) {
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
        aria-label={copy.chat.list.jumpToLatest}
        onClick={onJump}
        class={cn(
          'grid size-8 place-items-center rounded-full border bg-card/90 text-muted-foreground shadow-popover backdrop-blur-md transition-colors hover:bg-accent hover:text-foreground',
          !atBottom && 'pointer-events-auto'
        )}
      >
        <ArrowDown size={14} />
      </button>
    </div>
  );
}
