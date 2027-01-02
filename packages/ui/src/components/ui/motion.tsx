import { LET_GO } from '../chat/reveal-row';
import type { AnimationEvent as ReactAnimationEvent, ReactNode, RefObject } from 'react';
import { useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react';
import { cn } from '@/lib/utils';
import { copy } from '@mempengy/themes/active';
import { createFollower } from './follower';

/**
 * Keeps a non-Radix popover mounted while its CSS exit animation plays, unmounting on `animationend`.
 * Pair with `className="popover-motion"`, `data-state={state}`, and `data-side="..."`.
 */
export function useAnimatedPresence(open: boolean, exitMs = 220) {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) {
    setMounted(true);
  }

  useEffect(() => {
    if (open) {
      setMounted(true);

      return;
    }

    if (!mounted) {
      return;
    }

    const timer = window.setTimeout(() => setMounted(false), exitMs);

    return () => window.clearTimeout(timer);
  }, [open, mounted, exitMs]);
  const onAnimationEnd = (e: ReactAnimationEvent) => {
    if (!open && e.target === e.currentTarget) {
      setMounted(false);
    }
  };

  return { mounted: open || mounted, state: (open ? 'open' : 'closed') as 'open' | 'closed', onAnimationEnd };
}

/** How long a disclosure takes to close. Must cover the `duration-300` below. */
const COLLAPSE_MS = 300;

/** Height-animated disclosure using the grid 0fr→1fr trick: no JS measuring, no layout jank. */
export function Collapse({
  open,
  children,
  className: cls,
  shouldUnmountClosed = false
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
  /** Draws the children only while they can be seen, for content that is long or keeps changing. They lose their own state when it closes. */
  shouldUnmountClosed?: boolean;
}) {
  const { mounted: isShowing } = useAnimatedPresence(open, COLLAPSE_MS);

  return (
    <div
      className={cn('grid transition-[grid-template-rows,opacity] duration-300 ease-[var(--ease)]', cls)}
      style={{ gridTemplateRows: open ? '1fr' : '0fr', opacity: open ? 1 : 0 }}
      aria-hidden={!open}
    >
      <div className="min-h-0 overflow-hidden">{(!shouldUnmountClosed || isShowing) && children}</div>
    </div>
  );
}

export function AnimatedCheck({ size = 14, animate = true, className: cls }: { size?: number; animate?: boolean; className?: string }) {
  return (
    <svg
      className={cn(animate && 'check pop', cls)}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 8.5l3.2 3.2L13 5" />
    </svg>
  );
}

export function Dots() {
  return (
    <span className="dots inline-flex items-center align-middle" aria-hidden>
      <span />
      <span />
      <span />
    </span>
  );
}

export function Caret() {
  return <span className="caret" />;
}

/** Streams text in, like tokens arriving. */
export function Typewriter({ text, cps = 140 }: { text: string; cps?: number }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    setCount(0);
    const start = performance.now();
    let raf = 0;
    const tick = (time: number) => {
      const shownLength = Math.min(text.length, Math.floor(((time - start) / 1000) * cps));
      setCount(shownLength);
      if (shownLength < text.length) {
        raf = requestAnimationFrame(tick);
      }
    };

    raf = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(raf);
    // oxlint-disable-next-line react/exhaustive-deps -- a new speed must not restart the typing
  }, [text]);

  return (
    <>
      {text.slice(0, count)}
      {count < text.length && <Caret />}
    </>
  );
}

/** Tells the follower about input on the scroller and about its content changing size. Returns the undo. */
function watchScroller(el: HTMLElement, follower: ReturnType<typeof createFollower>): () => void {
  const onWheel = (e: WheelEvent) => e.deltaY < 0 && follower.release();
  const onKey = (e: KeyboardEvent) => ['ArrowUp', 'PageUp', copy.app.home].includes(e.key) && follower.release();
  el.addEventListener('scroll', follower.onScroll, { passive: true });
  el.addEventListener('wheel', onWheel, { passive: true });
  el.addEventListener('touchmove', follower.release, { passive: true });
  el.addEventListener('keydown', onKey);
  el.addEventListener(LET_GO, follower.release);
  // Content is swapped (empty state <-> messages), so watch the scroller and its children.
  const resizes = new ResizeObserver(() => {
    follower.syncNear();
    follower.kick();
  });
  const watch = () => {
    resizes.disconnect();
    resizes.observe(el);
    for (const child of Array.from(el.children)) {
      resizes.observe(child);
    }

    follower.syncNear();
    follower.kick();
  };

  const mutations = new MutationObserver(watch);
  mutations.observe(el, { childList: true });
  watch();

  return () => {
    el.removeEventListener('scroll', follower.onScroll);
    el.removeEventListener('wheel', onWheel);
    el.removeEventListener('touchmove', follower.release);
    el.removeEventListener(LET_GO, follower.release);
    el.removeEventListener('keydown', onKey);
    resizes.disconnect();
    mutations.disconnect();
  };
}

interface StickOptions {
  /** Holds at the first line of a long new reply instead of following past it; see createFollower. */
  getNewestId?: () => number;
}

/**
 * Keeps a scroller following the bottom while content grows, easing toward it instead of jumping.
 * Scrolling up (wheel, touch, keys) lets go; scrolling back near the bottom, or calling follow(), picks it up again.
 * With `getNewestId`, it also stops at the first line of a long new reply, and `heldId` names that reply.
 * Opening is not growth: a new `key` starts at the bottom with no animation, and stays there until `ready` and briefly after.
 */
export function useStickToBottom<ScrollElement extends HTMLElement>(key?: string | null, ready = true, { getNewestId }: StickOptions = {}) {
  const [el, setEl] = useState<ScrollElement | null>(null);
  const elRef = useRef<ScrollElement | null>(null);
  const ref = useMemo<RefObject<ScrollElement | null>>(
    () => ({
      get current() {
        return elRef.current;
      },
      set current(next: ScrollElement | null) {
        if (elRef.current === next) {
          return;
        }

        elRef.current = next;
        setEl(next);
      }
    }),
    []
  );
  const api = useRef({ follow: () => {}, jump: () => {} });
  const [atBottom, setAtBottom] = useState(true);
  const [heldId, setHeldId] = useState<number | null>(null);
  // The follower outlives a render, so it reads the newest one's answer.
  const newestId = useRef(getNewestId);
  newestId.current = getNewestId;
  // A layout effect, so that an opened chat is already at the bottom when first painted.
  useLayoutEffect(() => {
    if (!el) {
      api.current = { follow: () => {}, jump: () => {} };

      return;
    }

    const follower = createFollower(el, {
      ready,
      getNewestId: newestId.current && (() => newestId.current!()),
      setAtBottom,
      setHeldId
    });
    const unwatch = watchScroller(el, follower);
    api.current = { follow: follower.follow, jump: follower.jump };

    return () => {
      follower.stop();
      unwatch();
    };
  }, [el, key, ready]);

  return { ref, follow: () => api.current.follow(), jump: () => api.current.jump(), atBottom, heldId };
}
