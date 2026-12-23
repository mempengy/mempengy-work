import { colorOf } from '../actors/colors';
import { hatList, huddle, memberNames } from './state';

interface Known {
  name: string;
  color: string;
  threadId?: string;
}

/** Every expert a message may name, with its colour, and the thread to open when it has one in this chat. Members of the huddle come first, then those the chat had before, then the rest. */
export function knownExperts(): Known[] {
  const out = new Map<string, Known>();
  const add = (known: Known) => {
    if (!out.has(known.name.toLowerCase())) {
      out.set(known.name.toLowerCase(), known);
    }
  };

  for (const member of huddle.value?.members ?? []) {
    if (member.status !== 'removed') {
      add({ name: member.name, color: colorOf(member.color), threadId: member.threadId });
    }
  }

  const colorByName = (name: string) => colorOf(hatList.value.find((hat) => hat.name.toLowerCase() === name.toLowerCase())?.color ?? 2);
  for (const [threadId, name] of Object.entries(memberNames.value)) {
    add({ name, color: colorByName(name), threadId });
  }

  for (const hat of hatList.value) {
    add({ name: hat.name, color: colorOf(hat.color) });
  }

  return [...out.values()];
}
