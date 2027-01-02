import { Sparkles } from 'lucide-react';
import type { RefObject } from 'react';
import { actorColor, actorName } from '@/state';
import type { Actor } from '@mempengy/shared/actor';
import { copy } from '@mempengy/themes/active';
import { ActorMark } from '../../actors/ActorMark';
import { ProfilePopover, profileForActor } from '../../actors/ProfilePopover';
import type { DocLayout } from './use-doc-layout';

/** Where sections are still to be written, and what the agent has just changed. */
export function ChangeMarks({ marks, spots, who }: { marks: DocLayout['marks']; spots: DocLayout['spots']; who: Actor }) {
  return (
    <>
      {marks.map((mark, i) => (
        <div
          key={i}
          className="placeholder pointer-events-none absolute flex items-center rounded-md px-3 text-[13px] text-muted-foreground"
          style={{ top: mark.top, left: mark.left, width: mark.width, height: mark.height }}
        >
          <span className="truncate">{copy.editor.doc.writing(mark.intent)}</span>
        </div>
      ))}
      {spots.map((spot) => (
        <div
          key={spot.id}
          className="enter-soft pointer-events-none absolute rounded-r-sm border-l-2"
          style={{
            top: spot.top,
            left: spot.left - 8,
            width: spot.width + 8,
            height: spot.height,
            borderColor: actorColor(who),
            background: `${actorColor(who)}12`
          }}
        >
          {spot.first && (
            <ProfilePopover profile={profileForActor(who)} className="pointer-events-auto absolute right-0 top-0 flex -translate-y-1/2 items-center rounded-sm">
              <span
                className="flex items-center gap-0.5 rounded-sm px-1.5 text-[10px] font-medium leading-4 text-on-color"
                style={{ background: actorColor(who) }}
              >
                {who === 'persona' && <Sparkles size={9} aria-hidden />}
                <ActorMark actor={who} size={14} />
                {actorName(who)}
              </span>
            </ProfilePopover>
          )}
        </div>
      ))}
    </>
  );
}

/** Points to a change that is above or below the view. */
export function AwayButton({ away, who, body }: { away: NonNullable<DocLayout['away']>; who: Actor; body: RefObject<HTMLDivElement | null> }) {
  return (
    <button
      className="enter-soft absolute left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium text-on-color shadow-popover"
      style={{ background: actorColor(who), ...(away.below ? { bottom: 8 } : { top: 36 }) }}
      onClick={() => body.current?.querySelector<HTMLElement>(`[data-id="${away.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })}
    >
      {who === 'persona' && <Sparkles size={11} aria-hidden />}
      <ActorMark actor={who} size={16} />
      {copy.editor.doc.edited(actorName(who), away.below ? copy.editor.doc.below : copy.editor.doc.above)}
    </button>
  );
}
