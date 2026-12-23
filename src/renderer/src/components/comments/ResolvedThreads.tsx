import { ChevronRight } from 'lucide-preact';
import type { VNode } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { cn } from '@/lib/utils';
import { copy } from '../../../../themes/active';

/** Cards after this many arrive together, so that a long list is not slow to appear. */
const STAGGERED = 4;
const STAGGER_MS = 40;

/** The resolved threads, folded away under their toggle. They unfold below it, so the open threads do not move. */
export function ResolvedThreads({ cards }: { cards: VNode[] }) {
  const [isShown, setShown] = useState(false);
  // The cards are not drawn until first asked for, and stay after that to fold away.
  const [isDrawn, setDrawn] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  if (!cards.length) {
    return null;
  }

  // Opened at the foot of the pane, nothing would be seen to happen.
  const bringIntoView = (e: TransitionEvent) => {
    const button = toggle.current!;
    const scroller = button.parentElement!;
    const isLow = button.getBoundingClientRect().bottom > scroller.getBoundingClientRect().bottom - 80;
    if (isShown && isLow && e.target === e.currentTarget) {
      button.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  };

  return (
    <>
      <button
        ref={toggle}
        type="button"
        aria-expanded={isShown}
        class="flex w-full items-center justify-center gap-1 py-1 text-[11px] text-muted-foreground hover:text-foreground"
        onClick={() => {
          setShown(!isShown);
          setDrawn(true);
        }}
      >
        <ChevronRight size={12} class={cn('transition-transform duration-200', isShown && 'rotate-90')} aria-hidden />
        {copy.editor.comments.resolvedToggle(isShown ? copy.common.hide : copy.common.show, cards.length)}
      </button>
      <div class="unfold" data-state={isShown ? 'open' : 'closed'} onTransitionEnd={bringIntoView}>
        <div>
          {isDrawn &&
            cards.map((card, i) => (
              <div key={card.key} class="unfold-item pt-3" style={{ animationDelay: isShown ? `${Math.min(i, STAGGERED) * STAGGER_MS}ms` : '0ms' }}>
                {card}
              </div>
            ))}
        </div>
      </div>
    </>
  );
}
