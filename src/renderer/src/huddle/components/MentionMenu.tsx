import { Fragment } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { api } from '@/api';
import { cn } from '@/lib/utils';
import type { HuddleTeam } from '../../../../shared/ipc';
import type { Hat } from '../../../../shared/huddle/hats';
import { mentionItems, mentionQuery, type MentionItem } from '../../../../shared/huddle/mentions';
import { huddle, memberNames } from '../state';
import { activeId } from '../../state';
import { copy } from '../../../../themes/active';

/**
 * The @ menu of the message box: the huddle's members, the experts it had, and the experts not yet in it.
 * Empty when the draft has no @ word at its end, or while the slash menu is open.
 */
export function useMentionList(draft: string, slashing: boolean, slashMenuOpen: boolean): MentionItem[] {
  const mention = slashing ? null : mentionQuery(draft);
  const [hats, setHats] = useState<Hat[]>([]);
  const [teams, setTeams] = useState<HuddleTeam[]>([]);
  useEffect(() => {
    if (mention !== null) {
      void api.hats.list(activeId.value ?? undefined).then(setHats, () => setHats([]));
      void api.teams.list().then(setTeams, () => setTeams([]));
    }
  }, [mention !== null]);
  if (mention === null || slashMenuOpen) {
    return [];
  }

  return mentionItems(mention, {
    members: (huddle.value?.members ?? [])
      .filter((m) => m.status !== 'removed')
      .map((m) => ({ name: m.name, hatId: m.hatId, doing: m.doing, status: m.status })),
    past: Object.values(memberNames.value).flatMap((name) => {
      const h = hats.find((x) => x.name === name);

      return h ? [{ name, hatId: h.id }] : [];
    }),
    hats,
    teams
  });
}

export function MentionMenu({
  items,
  pick,
  onHover,
  onPick
}: {
  items: MentionItem[];
  pick: number;
  onHover: (i: number) => void;
  onPick: (c: MentionItem) => void;
}) {
  return (
    <div
      role="listbox"
      aria-label={copy.huddle.mention.title}
      class="absolute inset-x-0 bottom-full z-20 mb-2 max-h-72 origin-bottom overflow-y-auto rounded-lg border bg-popover p-1.5 shadow-popover"
    >
      {items.map((c, i) => (
        <Fragment key={`${c.group}-${c.hatId}`}>
          {c.group !== items[i - 1]?.group && (
            <div role="presentation" class="px-3 py-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {c.group}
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
              onPick(c);
            }}
          >
            <span class="shrink-0 font-medium">@{c.name}</span>
            <span class="min-w-0 truncate text-muted-foreground">{c.hint}</span>
          </button>
        </Fragment>
      ))}
      <div class="px-3 pt-1.5 pb-0.5 text-[11px] text-muted-foreground">{copy.huddle.mention.hint}</div>
    </div>
  );
}
