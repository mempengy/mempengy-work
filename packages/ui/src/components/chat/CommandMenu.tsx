import { Fragment } from 'preact';
import { useRef } from 'preact/hooks';
import { cn } from '@/lib/utils';
import { useAnimatedPresence } from '../ui/motion';
import type { Command } from './commands';

/** The commands and skills that match what is typed. While it closes it keeps showing the last ones that did. */
export function CommandMenu({
  matches,
  pick,
  onHover,
  onRun
}: {
  matches: Command[];
  pick: number;
  onHover: (index: number) => void;
  onRun: (command: Command) => void;
}) {
  const presence = useAnimatedPresence(matches.length > 0);
  const lastMatches = useRef(matches);
  if (matches.length) {
    lastMatches.current = matches;
  }

  const shown = matches.length ? matches : lastMatches.current;
  if (!presence.mounted) {
    return null;
  }

  return (
    <div
      role="listbox"
      data-state={presence.state}
      data-side="top"
      onAnimationEnd={presence.onAnimationEnd}
      class="popover-motion absolute inset-x-0 bottom-full z-20 mb-2 max-h-72 origin-bottom overflow-y-auto rounded-lg border bg-popover p-1.5 shadow-popover"
    >
      {shown.map((command, i) => (
        <Fragment key={command.name}>
          {command.group !== shown[i - 1]?.group && (
            <div role="presentation" class="px-3 py-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {command.group}
            </div>
          )}
          <button
            ref={i === pick ? (el: HTMLButtonElement | null) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
            role="option"
            aria-selected={i === pick}
            class={cn(
              'flex w-full scroll-mt-7 items-baseline gap-3 rounded-sm px-3 py-2 text-left text-[13px] transition-colors',
              i === pick ? 'bg-accent' : 'hover:bg-accent/60'
            )}
            onMouseEnter={() => onHover(i)}
            onMouseDown={(e) => {
              e.preventDefault();
              onRun(command);
            }}
          >
            <span class="shrink-0 font-medium">{command.name}</span>
            <span class="min-w-0 truncate text-muted-foreground">{command.hint}</span>
          </button>
        </Fragment>
      ))}
    </div>
  );
}
