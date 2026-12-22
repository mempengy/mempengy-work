import { huddle } from '../state';
import { ActorMark, memberLook } from './huddle-messages';
import { copy } from '../../../../themes/active';

/** What a claim's part reads as to the user: a heading's text, "slide 3", a range, a node, or the whole page. */
export const partLabel = (part: string): string => {
  if (part === 'page') {
    return copy.huddle.claim.page;
  }

  if (part.startsWith('heading:')) {
    return part.slice('heading:'.length);
  }

  if (part.startsWith('slide:')) {
    return copy.huddle.claim.slide(part.slice('slide:'.length));
  }

  if (part.startsWith('range:')) {
    return part.slice('range:'.length);
  }

  if (part.startsWith('node:')) {
    return copy.huddle.claim.node(part.slice('node:'.length));
  }

  return part;
};

/** Who is working on which part of this artifact right now, in each member's colour. Empty when no huddle has a claim here. */
export function ClaimNote({ artifactId, class: cls }: { artifactId: number; class?: string }) {
  const claims = (huddle.value?.claims ?? []).filter((claim) => claim.artifactId === artifactId);
  if (!claims.length) {
    return null;
  }

  return (
    <div class={cls ?? 'flex flex-wrap items-center gap-1.5 px-3 py-1'} aria-live="polite">
      {claims.map((claim) => {
        const who = memberLook(claim.actor);

        return (
          <span
            key={`${claim.part}:${claim.actor}`}
            class="pop inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-on-color"
            style={{ background: who.color }}
          >
            <ActorMark actor={claim.actor} size={16} />
            <span key={partLabel(claim.part)} class="ticker-in">
              {copy.huddle.claim.editing(who.name, partLabel(claim.part))}
            </span>
          </span>
        );
      })}
    </div>
  );
}
