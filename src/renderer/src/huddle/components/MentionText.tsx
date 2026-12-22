import type { ComponentChildren } from 'preact';
import { colorOf } from '../../actors/colors';
import { hatList, huddle, loadHats, memberNames } from '../state';
import { openTrace } from './huddle-messages';
import { copy } from '../../../../themes/active';

interface Known {
  name: string;
  color: string;
  threadId?: string;
}

/** Every expert a message may name, with its colour, and the thread to open when it has one in this chat. Members of the huddle come first, then those the chat had before, then the rest. */
function knownExperts(): Known[] {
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

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A message's words with each @Expert in that expert's colour and semibold. A name of an expert that has a thread in this chat opens
 * its work log when clicked; elsewhere (a huddle that has not started, an expert not in it) it is only highlighted.
 */
export function MentionText({ text }: { text: string }) {
  loadHats();
  const experts = knownExperts();
  if (!text.includes('@') || !experts.length) {
    return <>{text}</>;
  }

  const names = [...experts].sort((left, right) => right.name.length - left.name.length).map((e) => escape(e.name));
  const re = new RegExp(`(?<![\\w-])@(${names.join('|')})(?![\\w-])`, 'gi');
  const parts: ComponentChildren[] = [];
  let at = 0;
  for (const match of text.matchAll(re)) {
    const e = experts.find((expert) => expert.name.toLowerCase() === match[1].toLowerCase());
    if (!e || match.index === undefined) {
      continue;
    }

    if (match.index > at) {
      parts.push(text.slice(at, match.index));
    }

    const label = `@${match[1]}`;
    parts.push(
      e.threadId ? (
        <button
          key={match.index}
          type="button"
          class="cursor-pointer font-semibold hover:underline"
          style={{ color: e.color }}
          title={copy.huddle.openWorkLog(e.name)}
          onClick={() => openTrace(e.threadId!, e.name)}
        >
          {label}
        </button>
      ) : (
        <span key={match.index} class="font-semibold" style={{ color: e.color }}>
          {label}
        </span>
      )
    );
    at = match.index + match[0].length;
  }

  if (at < text.length) {
    parts.push(text.slice(at));
  }

  return <>{parts}</>;
}
