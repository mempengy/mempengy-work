import type { ComponentChildren } from 'preact';
import { loadHats } from '../state';
import { personaName } from '../../state';
import { PERSONA_COLOR } from '../../actors/looks';
import { knownExperts } from '../known-experts';
import { openTrace } from './huddle-messages';
import { copy } from '../../../../themes/active';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A message's words with each @Expert in that expert's colour and semibold. A name of an expert that has a thread in this chat opens
 * its work log when clicked; elsewhere (a huddle that has not started, an expert not in it) it is only highlighted.
 */
export function MentionText({ text }: { text: string }) {
  loadHats();
  // The agent goes first, so its name finds it. It has no work log to open from here.
  const experts = [{ name: personaName(), color: PERSONA_COLOR, threadId: undefined }, ...knownExperts()];
  if (!text.includes('@')) {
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
