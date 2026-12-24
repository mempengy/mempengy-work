import { Fragment } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import type { MentionEntry } from '@/chat-slots';
import { cn } from '@/lib/utils';
import { PERSONA_ENTRY_ID } from '../comments/use-mentions';
import { copy } from '../../../../themes/active';

/** Floating over what is above its field, or filling a popover that does the floating. */
type MenuPlacement = 'above' | 'popover';

const PLACEMENTS: Record<MenuPlacement, string> = {
  above: 'absolute inset-x-0 bottom-full z-20 mb-2 max-h-72 origin-bottom shadow-popover',
  popover: 'max-h-[min(18rem,var(--radix-popover-content-available-height))] border-0'
};

/** Whoever the @ word in the message box may name. */
export function MentionMenu({
  items,
  pick,
  onHover,
  onPick,
  placement = 'above'
}: {
  items: MentionEntry[];
  pick: number;
  onHover: (i: number) => void;
  onPick: (item: MentionEntry) => void;
  placement?: MenuPlacement;
}) {
  const list = useRef<HTMLDivElement>(null);
  // The keys move the choice past what is in view, so the list follows it. The first choice also shows the heading over it.
  useEffect(() => {
    if (pick === 0) {
      list.current?.scrollTo({ top: 0 });
    } else {
      list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    }
  }, [pick, items.length]);

  return (
    <div
      ref={list}
      role="listbox"
      aria-label={copy.huddle.mention.title}
      class={cn('overflow-y-auto overflow-x-hidden rounded-lg border bg-popover p-1.5', PLACEMENTS[placement])}
    >
      {items.map((item, i) => (
        <Fragment key={`${item.group}-${item.id}`}>
          {item.group !== items[i - 1]?.group && (
            <div role="presentation" class="px-3 py-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {item.group}
            </div>
          )}
          <button
            role="option"
            aria-selected={i === pick}
            class={cn(
              'flex w-full items-baseline gap-3 rounded-md px-3 py-2 text-left text-[13px] transition-colors',
              i === pick ? 'bg-accent' : 'hover:bg-accent/60'
            )}
            onMouseEnter={() => onHover(i)}
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(item);
            }}
          >
            <span class="min-w-0 truncate font-medium" title={`@${item.name}`}>
              @{item.name}
            </span>
            <span class="min-w-0 shrink-[2] truncate text-muted-foreground">{item.hint}</span>
          </button>
        </Fragment>
      ))}
      <div class="px-3 pt-1.5 pb-0.5 text-[11px] text-muted-foreground">
        {items[pick]?.id === PERSONA_ENTRY_ID ? copy.huddle.mention.personaHint(items[pick].name) : copy.huddle.mention.hint}
      </div>
    </div>
  );
}
