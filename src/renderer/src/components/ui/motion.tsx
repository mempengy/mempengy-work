import type { ComponentChildren, RefObject } from 'preact';
import { useEffect, useMemo, useRef, useState, useLayoutEffect } from 'preact/hooks';
import { cn } from '@/lib/utils';
import { api } from '@/api';
import { copy } from '../../../../themes/active';

/**
 * Keeps Radix Content's own Presence in charge of unmounting while its Portal stays mounted (`forceMount`).
 * Under Preact, Context flushes shallowest-first so Portal's Presence runs its layout effect before Content writes
 * `data-state="closed"`, causing uncontrolled menus and popovers to unmount immediately without playing exit animations.
 */
export const UNMOUNT_ON_CLOSE = false as unknown as true;

/**
 * Keeps a non-Radix popover mounted while its CSS exit animation plays, unmounting on `animationend`.
 * Pair with `class="popover-motion"`, `data-state={state}`, and `data-side="..."`.
 */
export function useAnimatedPresence(open: boolean) {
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

    const timer = window.setTimeout(() => setMounted(false), 220);

    return () => window.clearTimeout(timer);
  }, [open, mounted]);
  const onAnimationEnd = (e: AnimationEvent) => {
    if (!open && e.target === e.currentTarget) {
      setMounted(false);
    }
  };

  return { mounted: open || mounted, state: (open ? 'open' : 'closed') as 'open' | 'closed', onAnimationEnd };
}

/** Height-animated disclosure using the grid 0fr→1fr trick: no JS measuring, no layout jank. */
export function Collapse({ open, children, class: cls }: { open: boolean; children: ComponentChildren; class?: string }) {
  return (
    <div
      class={cn('grid transition-[grid-template-rows,opacity] duration-300 ease-[var(--ease)]', cls)}
      style={{ gridTemplateRows: open ? '1fr' : '0fr', opacity: open ? 1 : 0 }}
      aria-hidden={!open}
    >
      <div class="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

export function AnimatedCheck({ size = 14, animate = true, class: cls }: { size?: number; animate?: boolean; class?: string }) {
  return (
    <svg
      class={cn(animate && 'check pop', cls)}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M3 8.5l3.2 3.2L13 5" />
    </svg>
  );
}

export function Dots() {
  return (
    <span class="dots inline-flex items-center align-middle" aria-hidden>
      <span />
      <span />
      <span />
    </span>
  );
}

export function Caret() {
  return <span class="caret" />;
}

/** Streams text in, like tokens arriving. */
export function Typewriter({ text, cps = 140 }: { text: string; cps?: number }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    setN(0);
    const start = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const v = Math.min(text.length, Math.floor(((t - start) / 1000) * cps));
      setN(v);
      if (v < text.length) {
        raf = requestAnimationFrame(tick);
      }
    };

    raf = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(raf);
  }, [text]);

  return (
    <>
      {text.slice(0, n)}
      {n < text.length && <Caret />}
    </>
  );
}

/**
 * Keeps a scroller following the bottom while content grows, easing toward it instead of jumping.
 * Scrolling up (wheel, touch, keys) lets go; scrolling back near the bottom, or calling follow(), picks it up again.
 * Opening is not growth: a new `key` starts at the bottom with no animation, and stays there until `ready` and briefly after.
 */
export function useStickToBottom<T extends HTMLElement>(key?: string | null, ready = true) {
  const [el, setEl] = useState<T | null>(null);
  const elRef = useRef<T | null>(null);
  const ref = useMemo<RefObject<T | null>>(
    () => ({
      get current() {
        return elRef.current;
      },
      set current(next: T | null) {
        if (elRef.current === next) {
          return;
        }

        elRef.current = next;
        setEl(next);
      }
    }),
    []
  );
  const api = useRef<{ follow: () => void }>({ follow: () => {} });
  const [atBottom, setAtBottom] = useState(true);
  // A layout effect, so that an opened chat is already at the bottom when first painted.
  useLayoutEffect(() => {
    if (!el) {
      api.current.follow = () => {};

      return;
    }

    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let pinned = true;
    let near = true;
    let raf = 0;
    // Late layout (highlighting, images) still counts as part of opening.
    const settled = ready ? performance.now() + 500 : Infinity;
    const opening = () => performance.now() < settled;
    setAtBottom(true);
    const syncNear = () => {
      const next = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
      if (next !== near) {
        near = next;
        setAtBottom(next);
      }

      return next;
    };

    const step = () => {
      raf = 0;
      const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
      if (!pinned || gap < 0.5) {
        syncNear();

        return;
      }

      el.scrollTop += reduced || opening() ? gap : Math.max(1, gap * 0.16); // ease out: big gaps close fast, the last pixels glide
      raf = requestAnimationFrame(step);
    };

    const kick = () => {
      if (opening()) {
        cancelAnimationFrame(raf);
        step(); // now, not next frame, so the unscrolled position is never painted
      } else if (!raf) {
        raf = requestAnimationFrame(step);
      }
    };

    const release = () => {
      pinned = false;
      syncNear();
    };

    const onScroll = () => {
      if (syncNear()) {
        pinned = true;
      }
    };

    const onWheel = (e: WheelEvent) => e.deltaY < 0 && release();
    const onKey = (e: KeyboardEvent) => ['ArrowUp', 'PageUp', copy.app.home].includes(e.key) && release();
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchmove', release, { passive: true });
    el.addEventListener('keydown', onKey);
    // Content is swapped (empty state <-> messages), so watch the scroller and its children.
    const ro = new ResizeObserver(() => {
      syncNear();
      kick();
    });
    const watch = () => {
      ro.disconnect();
      ro.observe(el);
      for (const c of Array.from(el.children)) {
        ro.observe(c);
      }

      syncNear();
      kick();
    };

    const mo = new MutationObserver(watch);
    mo.observe(el, { childList: true });
    watch();
    api.current.follow = () => {
      pinned = true;
      near = true;
      setAtBottom(true);
      kick();
    };

    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchmove', release);
      el.removeEventListener('keydown', onKey);
      ro.disconnect();
      mo.disconnect();
    };
  }, [el, key, ready]);

  return { ref, follow: () => api.current.follow(), atBottom };
}
