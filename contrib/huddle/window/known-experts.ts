import { colorOf } from '../../../src/renderer/src/actors/colors';
import { PERSONA_COLOR } from '../../../src/renderer/src/actors/looks';
import { personaName } from '../../../src/renderer/src/state';
import { hatList, huddleOf, memberNamesOf } from './state';

interface Known {
  name: string;
  color: string;
  threadId?: string;
}

/** Everyone a message may name, with their colour, and the thread to open for an expert that has one in this chat. The chat's agent comes first, then members of the huddle, then those the chat had before, then the rest. */
export function knownNames(threadId: string | null): Known[] {
  const out = new Map<string, Known>();
  const add = (known: Known) => {
    if (!out.has(known.name.toLowerCase())) {
      out.set(known.name.toLowerCase(), known);
    }
  };

  add({ name: personaName(), color: PERSONA_COLOR });

  for (const member of huddleOf(threadId)?.members ?? []) {
    if (member.status !== 'removed') {
      add({ name: member.name, color: colorOf(member.color), threadId: member.threadId });
    }
  }

  const colorByName = (name: string) => colorOf(hatList.value.find((hat) => hat.name.toLowerCase() === name.toLowerCase())?.color ?? 2);
  for (const [memberId, name] of Object.entries(memberNamesOf(threadId))) {
    add({ name, color: colorByName(name), threadId: memberId });
  }

  for (const hat of hatList.value) {
    add({ name: hat.name, color: colorOf(hat.color) });
  }

  return [...out.values()];
}
