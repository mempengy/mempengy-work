import type { ComponentChildren } from 'preact';
import { ProfilePopover, profileForName } from '../../actors/ProfilePopover';
import { loadHats } from '../state';
import { knownNames } from '../known-experts';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A message's words with each @Expert in that expert's colour and semibold. Clicking any mention opens its profile popover,
 * which includes a button to open its work log when it has a thread in this chat.
 */
export function MentionText({ text }: { text: string }) {
  loadHats();
  const experts = knownNames();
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
    const profile = profileForName(e.name);
    parts.push(
      profile ? (
        <ProfilePopover key={match.index} profile={profile} class="inline font-semibold hover:underline">
          <span style={{ color: e.color }}>{label}</span>
        </ProfilePopover>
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
