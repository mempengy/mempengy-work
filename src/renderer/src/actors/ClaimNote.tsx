import { usePaneThreadId } from '@/pane-context';
import { ActorMark } from './ActorMark';
import { ProfilePopover, profileForActor } from './ProfilePopover';
import { X } from 'lucide-preact';
import { claimsOn, memberLook, releaseClaim } from './looks';
import { copy } from '../../../themes/active';

/** What a claim's part reads as to the user: a heading's text, "slide 3", a range, a node, or the whole page. */
export const partLabel = (part: string): string => {
  if (part === 'page') {
    return copy.huddle.claim.page;
  }

  if (part.startsWith('heading:')) {
    return part.slice('heading:'.length);
  }

  if (part.startsWith('block:')) {
    return `“${part.slice('block:'.length)}…”`;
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

/** Who is working on which part of this artifact right now, in each member's colour. Empty when nobody has a claim here. */
export function ClaimNote({ artifactId, class: cls }: { artifactId: number; class?: string }) {
  // Two sections with one heading read the same, so they are said once.
  const threadId = usePaneThreadId();
  const claims = [...new Map(claimsOn(threadId, artifactId).map((claim) => [`${claim.part}:${claim.actor}`, claim])).values()];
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
            <ProfilePopover profile={profileForActor(claim.actor)} class="inline-flex items-center gap-1">
              <ActorMark actor={claim.actor} size={16} />
              <span key={partLabel(claim.part)} class="ticker-in">
                {copy.huddle.claim.editing(who.name, partLabel(claim.part))}
              </span>
            </ProfilePopover>
            <button
              type="button"
              class="-mr-1 rounded-full p-0.5 opacity-70 hover:bg-on-color/20 hover:opacity-100 focus-visible:opacity-100"
              title={copy.huddle.claim.release}
              aria-label={copy.huddle.claim.releaseFrom(who.name, partLabel(claim.part))}
              // Said once for every section with this heading, so all of them are let go.
              onClick={() => releaseClaim({ ...claim, blockId: undefined })}
            >
              <X size={11} aria-hidden="true" />
            </button>
          </span>
        );
      })}
    </div>
  );
}
