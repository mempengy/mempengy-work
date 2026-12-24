import { useEffect, useRef, useState } from 'preact/hooks';
import { findMarks, findSpots, type Mark, type Spot } from '../doc-editor/positions';
import type { Changed } from '../doc-editor/markdown';
import { MARK_MS } from '../office/types';
import { useHeadingList } from './use-heading-list';

export type DocLayout = ReturnType<typeof useDocLayout>;

type Away = { id: string; below: boolean };

const marksEqual = (before: Mark[], after: Mark[]) =>
  before.length === after.length &&
  before.every(
    (mark, i) =>
      mark.top === after[i].top &&
      mark.left === after[i].left &&
      mark.width === after[i].width &&
      mark.height === after[i].height &&
      mark.intent === after[i].intent
  );

/** The first marked change, when none of them is in view. */
function findAway(spots: Spot[], view: DOMRect | undefined, top: number): Away | null {
  const seen = !view || spots.some((spot) => top + spot.top + spot.height > view.top && top + spot.top < view.bottom);

  return seen || !spots.length ? null : { id: spots[0].id, below: top + spots[0].top >= view.bottom };
}

/** Where things are on screen over the document: headings, pending sections, the agent's changes and the author line. */
export function useDocLayout() {
  const scroller = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const manual = useRef(false); // the user scrolled by hand, so stop following the agent
  const fresh = useRef(new Map<string, number>()); // blocks the agent changed -> when their mark ends
  const [marks, setMarks] = useState<Mark[]>([]);
  const [spots, setSpots] = useState<Spot[]>([]);
  const [away, setAway] = useState<Away | null>(null); // a marked change that is off screen
  const outline = useHeadingList({ wrap, body, scroller, manual });
  const [width, setWidth] = useState(0); // of the pane

  const measure = () => {
    const nextWidth = wrap.current?.clientWidth ?? 0;
    setWidth((cur) => (cur === nextWidth ? cur : nextWidth));
    outline.measureHeadings();
    const next = findMarks(body.current);
    setMarks((cur) => (marksEqual(cur, next) ? cur : next));
    const at = findSpots(body.current, fresh.current.keys());
    setSpots((cur) => (JSON.stringify(cur) === JSON.stringify(at) ? cur : at));
    const view = scroller.current?.getBoundingClientRect();
    const hidden = findAway(at, view, body.current?.getBoundingClientRect().top ?? 0);
    setAway((cur) => (cur?.id === hidden?.id && cur?.below === hidden?.below ? cur : hidden));
  };

  const highlight = (changed: Changed[]) => {
    for (const change of changed) {
      fresh.current.set(change.id, Date.now() + MARK_MS);
    }

    setTimeout(() => {
      for (const [block, until] of fresh.current) {
        if (until <= Date.now()) {
          fresh.current.delete(block);
        }
      }

      measure();
    }, MARK_MS + 50);
  };

  const clearChangeMarks = () => {
    setSpots([]);
    setAway(null);
  };

  return { scroller, wrap, body, manual, fresh, marks, spots, away, width, outline, measure, highlight, clearChangeMarks };
}

/** A new document starts at its top, and the positions are kept up to date while the editor redraws. */
export function useLayoutWatch(layout: DocLayout, id: string | null, docId: number) {
  const { manual, scroller, wrap, body, clearChangeMarks, measure } = layout;

  useEffect(() => {
    manual.current = false;
    scroller.current?.scrollTo({ top: 0 });
    clearChangeMarks();
    // oxlint-disable-next-line react/exhaustive-deps -- only for another document; the refs and the setters are stable
  }, [id, docId]);

  // Placeholders are redrawn when the editor re-renders blocks (typing, undo, paste) or the width changes.
  useEffect(() => {
    const el = body.current;
    if (!el) {
      return;
    }

    let raf = 0;
    const schedule = () => {
      if (raf) {
        return;
      }

      raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };

    const mo = new MutationObserver(schedule);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    // The text stops growing before the pane does.
    if (wrap.current) {
      ro.observe(wrap.current);
    }

    measure();

    return () => {
      mo.disconnect();
      ro.disconnect();
      if (raf) {
        cancelAnimationFrame(raf);
      }
    };
    // oxlint-disable-next-line react/exhaustive-deps -- watch once on mount
  }, []);
}
