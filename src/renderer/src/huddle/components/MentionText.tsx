import type { ComponentChildren } from 'preact';
import { colorOf } from '../hat-colors';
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
  const add = (k: Known) => {
    if (!out.has(k.name.toLowerCase())) {
      out.set(k.name.toLowerCase(), k);
    }
  };

  for (const m of huddle.value?.members ?? []) {
    if (m.status !== 'removed') {
      add({ name: m.name, color: colorOf(m.color), threadId: m.threadId });
    }
  }

  const colorByName = (name: string) => colorOf(hatList.value.find((h) => h.name.toLowerCase() === name.toLowerCase())?.color ?? 2);
  for (const [threadId, name] of Object.entries(memberNames.value)) {
    add({ name, color: colorByName(name), threadId });
  }

  for (const h of hatList.value) {
    add({ name: h.name, color: colorOf(h.color) });
  }

  return [...out.values()];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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

  const names = [...experts].sort((a, b) => b.name.length - a.name.length).map((e) => escape(e.name));
  const re = new RegExp(`(?<![\\w-])@(${names.join('|')})(?![\\w-])`, 'gi');
  const parts: ComponentChildren[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    const e = experts.find((x) => x.name.toLowerCase() === m[1].toLowerCase());
    if (!e || m.index === undefined) {
      continue;
    }

    if (m.index > at) {
      parts.push(text.slice(at, m.index));
    }

    const label = `@${m[1]}`;
    parts.push(
      e.threadId ? (
        <button
          key={m.index}
          type="button"
          class="cursor-pointer font-semibold hover:underline"
          style={{ color: e.color }}
          title={copy.huddle.openWorkLog(e.name)}
          onClick={() => openTrace(e.threadId!, e.name)}
        >
          {label}
        </button>
      ) : (
        <span key={m.index} class="font-semibold" style={{ color: e.color }}>
          {label}
        </span>
      )
    );
    at = m.index + m[0].length;
  }

  if (at < text.length) {
    parts.push(text.slice(at));
  }

  return <>{parts}</>;
}
