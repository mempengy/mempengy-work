import { useEffect, useState } from 'preact/hooks';
import type { HuddleTeam } from '../common/types';
import type { Hat } from '../common/hats';
import { applyItem, mentionItems, mentionQuery } from '../common/mentions';
import type { MentionEntry } from '../../../src/renderer/src/chat-slots';
import { huddle, memberNames } from './state';
import { activeId } from '../../../src/renderer/src/state';
import { huddleClient } from './client';

/**
 * The @ menu of the message box: the huddle's members, the experts it had, and the experts not yet in it.
 * Empty when the draft has no @ word at its end, or while the slash menu is open.
 */
export function useMentionList(draft: string, slashing: boolean, slashMenuOpen: boolean): MentionEntry[] {
  const mention = slashing ? null : mentionQuery(draft);
  const [hats, setHats] = useState<Hat[]>([]);
  const [teams, setTeams] = useState<HuddleTeam[]>([]);
  const hasMention = mention !== null;
  useEffect(() => {
    if (hasMention) {
      void huddleClient.listHats(activeId.value ?? undefined).then(setHats, () => setHats([]));
      void huddleClient.listTeams().then(setTeams, () => setTeams([]));
    }
  }, [hasMention]);
  if (mention === null || slashMenuOpen) {
    return [];
  }

  return mentionItems(mention, {
    members: (huddle.value?.members ?? [])
      .filter((member) => member.status !== 'removed')
      .map((member) => ({ name: member.name, hatId: member.hatId, doing: member.doing, status: member.status })),
    past: Object.values(memberNames.value).flatMap((name) => {
      const hat = hats.find((other) => other.name === name);

      return hat ? [{ name, hatId: hat.id }] : [];
    }),
    hats,
    teams
  }).map((item) => ({ id: item.hatId, group: item.group, name: item.name, hint: item.hint, applyTo: (text) => applyItem(text, item) }));
}
