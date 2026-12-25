import { applyMention, mentionedMembers, mentionQuery } from '../../../src/feature-api/shared';
import type { Hat } from './hats';

export { applyMention, mentionedMembers, mentionQuery };

/** A line of the @ menu: a member of this huddle, one that was in this chat before, or an expert not yet in it. */
export interface MentionItem {
  group: 'In this Huddle' | 'In this chat before' | 'Bring in an expert' | 'Teams';
  name: string;
  /** Empty for a team: its experts are in `names`. */
  hatId: string;
  /** A team's experts, in order: choosing the team writes each one's name. */
  names?: string[];
  hint: string;
  /** The member is in this huddle now. */
  active: boolean;
}

export interface MentionContext {
  /** Active members of the open chat's huddle (not removed). */
  members: { name: string; hatId: string; doing: string; status: string }[];
  /** Member names this chat had before, with the expert each one is. */
  past: { name: string; hatId: string }[];
  hats: Hat[];
  /** The user's saved teams. */
  teams?: { name: string; hatIds: string[] }[];
}

/** The menu items that match what is typed after @: names that start with it, in any case. */
export function mentionItems(query: string, ctx: MentionContext): MentionItem[] {
  const needle = query.toLowerCase();
  const starts = (name: string) => name.toLowerCase().startsWith(needle);
  const activeIds = new Set(ctx.members.map((member) => member.hatId));
  const items: MentionItem[] = [];
  for (const member of ctx.members) {
    if (starts(member.name)) {
      const rawHint = member.doing || member.status;
      const hint = rawHint ? rawHint.charAt(0).toUpperCase() + rawHint.slice(1) : '';
      items.push({ group: 'In this Huddle', name: member.name, hatId: member.hatId, hint, active: true });
    }
  }

  const seen = new Set<string>(activeIds);
  for (const past of ctx.past) {
    if (seen.has(past.hatId) || !starts(past.name)) {
      continue;
    }

    seen.add(past.hatId);
    items.push({ group: 'In this chat before', name: past.name, hatId: past.hatId, hint: 'Rejoins with what it knew', active: false });
  }

  for (const hat of ctx.hats) {
    if (seen.has(hat.id) || !starts(hat.name)) {
      continue;
    }

    items.push({ group: 'Bring in an expert', name: hat.name, hatId: hat.id, hint: hat.short, active: false });
  }

  for (const team of ctx.teams ?? []) {
    if (!starts(team.name)) {
      continue;
    }

    const names = team.hatIds.map((id) => ctx.hats.find((hat) => hat.id === id)?.name).filter((name): name is string => !!name);
    if (names.length) {
      items.push({ group: 'Teams', name: team.name, hatId: '', hint: names.join(', '), active: false, names });
    }
  }

  return items;
}

/** What choosing a menu item writes: its name, or for a team, each of its experts' names. */
export function applyItem(draft: string, item: MentionItem): string {
  return item.names ? item.names.reduce((text, name, i) => (i === 0 ? applyMention(text, name) : `${text}@${name} `), draft) : applyMention(draft, item.name);
}

/** The experts a message names with @. Names match hats in any case; a name that is no expert is left out. */
export function mentionedHats(text: string, hats: Hat[]): Hat[] {
  // A name can have spaces (the user's own experts do), so each expert's name is looked for in full, longest first.
  const out: Hat[] = [];
  for (const hat of [...hats].sort((left, right) => right.name.length - left.name.length)) {
    const name = hat.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^\\w-])@${name}(?![\\w-])`, 'i').test(text) && !out.includes(hat)) {
      out.push(hat);
    }
  }

  return out;
}
