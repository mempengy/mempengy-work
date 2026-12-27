import { useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import type { Heading } from '../DocOutline';
import { findHeadings } from '../doc-editor/positions';
import { fitsSideColumns } from '../comments/dock';
import { usePaneView } from '@/components/pane-view';

type Refs = {
  wrap: RefObject<HTMLDivElement | null>;
  body: RefObject<HTMLDivElement | null>;
  scroller: RefObject<HTMLDivElement | null>;
  /** The user scrolled by hand, so stop following the agent. */
  manual: { current: boolean };
};

/** The headings of the document on screen, the one being read, and whether the list fits beside the text. */
export function useHeadingList({ wrap, body, scroller, manual }: Refs) {
  const { outlineOpen } = usePaneView();
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [current, setCurrent] = useState<string | null>(null); // the heading being read
  const [rail, setRail] = useState(false);
  const picked = useRef(false); // a heading was chosen from the list: it stays marked until the user scrolls

  /** The last heading that has reached the top part of the view. */
  const follow = (list: Heading[]) => {
    if (picked.current) {
      return;
    }

    const line = (scroller.current?.getBoundingClientRect().top ?? 0) + 96;
    let at = list[0]?.id ?? null;
    for (const heading of list) {
      const el = body.current?.querySelector<HTMLElement>(`[data-id="${heading.id}"]`);
      if (el && el.getBoundingClientRect().top <= line) {
        at = heading.id;
      }
    }

    setCurrent(at);
  };

  const goTo = (block: string) => {
    manual.current = true;
    picked.current = true; // near the end it cannot reach the top, so the scroll position would mark another
    setCurrent(block);
    outlineOpen.value = false;
    body.current?.querySelector<HTMLElement>(`[data-id="${block}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  const measureHeadings = () => {
    const found = findHeadings(body.current);
    setHeadings((cur) => (JSON.stringify(cur) === JSON.stringify(found) ? cur : found));
    follow(found);
    setRail(fitsSideColumns(wrap.current?.clientWidth ?? 0));
  };

  return { headings, current, rail, picked, follow, goTo, measureHeadings };
}
