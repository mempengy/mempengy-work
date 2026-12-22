import { Fragment } from 'preact';
import type { MentionEntry } from '@/chat-slots';
import { cn } from '@/lib/utils';
import { copy } from '../../../../themes/active';

/** Whoever the @ word in the message box may name. */
export function MentionMenu({
  items,
  pick,
  onHover,
  onPick
}: {
  items: MentionEntry[];
  pick: number;
  onHover: (i: number) => void;
  onPick: (item: MentionEntry) => void;
}) {
  return (
    <div
      role="listbox"
      aria-label={copy.huddle.mention.title}
      class="absolute inset-x-0 bottom-full z-20 mb-2 max-h-72 origin-bottom overflow-y-auto rounded-lg border bg-popover p-1.5 shadow-popover"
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
              'flex w-full items-baseline gap-3 rounded-sm px-3 py-2 text-left text-[13px] transition-colors',
              i === pick ? 'bg-accent' : 'hover:bg-accent/60'
            )}
            onMouseEnter={() => onHover(i)}
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(item);
            }}
          >
            <span class="shrink-0 font-medium">@{item.name}</span>
            <span class="min-w-0 truncate text-muted-foreground">{item.hint}</span>
          </button>
        </Fragment>
      ))}
      <div class="px-3 pt-1.5 pb-0.5 text-[11px] text-muted-foreground">{copy.huddle.mention.hint}</div>
    </div>
  );
}
