import { usePaneThreadId } from '@/pane-context';
import type { ComponentChildren } from 'preact';
import { splitArtifactMarkers } from '../../../../src/shared/inline-artifact-links';
import { ArtifactLink } from '../../../../src/renderer/src/components/ArtifactLink';
import { ProfilePopover, profileForName } from '../../../../src/renderer/src/actors/ProfilePopover';
import { loadHats } from '../state';
import { knownNames } from '../known-experts';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function renderMentions(text: string, experts: ReturnType<typeof knownNames>): ComponentChildren {
  if (!text.includes('@')) {
    return text;
  }

  const names = [...experts].sort((left, right) => right.name.length - left.name.length).map((expert) => escape(expert.name));
  const re = new RegExp(`(?<![\\w-])@(${names.join('|')})(?![\\w-])`, 'gi');
  const parts: ComponentChildren[] = [];
  let at = 0;
  for (const match of text.matchAll(re)) {
    const expert = experts.find((candidate) => candidate.name.toLowerCase() === match[1].toLowerCase());
    if (!expert || match.index === undefined) {
      continue;
    }

    if (match.index > at) {
      parts.push(text.slice(at, match.index));
    }

    const label = `@${match[1]}`;
    const profile = profileForName(expert.name);
    parts.push(
      profile ? (
        <ProfilePopover key={match.index} profile={profile} class="inline font-semibold">
          <span class="hover:underline" style={{ color: expert.color }}>
            {label}
          </span>
        </ProfilePopover>
      ) : (
        <span key={match.index} class="font-semibold" style={{ color: expert.color }}>
          {label}
        </span>
      )
    );
    at = match.index + match[0].length;
  }

  if (at < text.length) {
    parts.push(text.slice(at));
  }

  return parts;
}

/**
 * A message's words with each @Expert in that expert's colour and semibold, and each [[doc:id|title]] marker rendered as an
 * ArtifactLink chip. Clicking any mention opens its profile popover, which includes a button to open its work log when it has
 * a thread in this chat.
 */
export function MentionText({ text }: { text: string }) {
  loadHats();
  const experts = knownNames(usePaneThreadId());
  const pieces = splitArtifactMarkers(text);

  return (
    <>
      {pieces.map((piece, i) =>
        piece.type === 'artifact' ? <ArtifactLink key={i} artifactId={piece.id} kind={piece.kind} title={piece.title} /> : renderMentions(piece.value, experts)
      )}
    </>
  );
}
