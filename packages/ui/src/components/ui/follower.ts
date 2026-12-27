/**
 * The scroll rules behind useStickToBottom: follow the bottom while content grows, let go when the reader scrolls up, and,
 * where asked to, hold at the first line of a reply too long to fit, so that it is read from the top.
 */

/** How close to the bottom still counts as being there. */
const NEAR_BOTTOM = 72;
/** Room left above a held reply's first line. */
const HOLD_MARGIN = 16;
/** A reply this much of the view's height, or more, is held. A shorter one is followed. */
const LONG_REPLY_SHARE = 0.8;

export interface FollowerOptions {
  /** False while the content is still loading. */
  ready: boolean;
  /**
   * Turns holding on. Gives the id of the newest block; only replies after it are held, so one that was already there when
   * following began never is. A reply is an element with `data-reply` set to its block id.
   */
  getNewestId?: () => number;
  setAtBottom: (atBottom: boolean) => void;
  /** The id of the reply the view is held at, or null. */
  setHeldId: (heldId: number | null) => void;
}

/** Following the bottom, held at a reply's first line, or let go by the reader. */
type Mode = 'following' | 'held' | 'released';

/** Which reply a scroller may be held at, and where that is. */
function createReplyHold(el: HTMLElement, { getNewestId, setHeldId }: FollowerOptions) {
  /** Replies up to this id are never held: they were there already, or have been held once. */
  let lastSeenId = getNewestId?.() ?? 0;
  let heldId = 0;
  setHeldId(null);

  const findReplies = () => Array.from(el.querySelectorAll<HTMLElement>('[data-reply]'), (reply) => ({ reply, id: Number(reply.getAttribute('data-reply')) }));
  /** The height of what stays over the top of the view, marked `data-scroll-cover`. */
  const findCoverHeight = () => el.querySelector<HTMLElement>('[data-scroll-cover]')?.offsetHeight ?? 0;
  /** The scroll position that puts a reply's first line at the top of what can be seen. */
  const topOf = (reply: HTMLElement) => el.scrollTop + reply.getBoundingClientRect().top - el.getBoundingClientRect().top - findCoverHeight() - HOLD_MARGIN;

  return {
    topOf,
    /** The first reply not yet seen that is too long to fit. */
    findLong: () =>
      getNewestId
        ? findReplies().find(({ reply, id }) => id > lastSeenId && reply.getBoundingClientRect().height >= el.clientHeight * LONG_REPLY_SHARE)
        : undefined,
    /** The newest reply under the held one. */
    findNewer: () =>
      findReplies()
        .reverse()
        .find(({ id }) => id > heldId),
    /**
     * Whether the reader has scrolled past the point the view was held at. The scroll event of our own last step has not,
     * however near the bottom it is. A reply that is no longer drawn is far out of view.
     */
    isPast: () => {
      const held = findReplies().find(({ id }) => id === heldId);

      return !held || el.scrollTop > topOf(held.reply) + 4;
    },
    take: (id: number) => {
      heldId = id;
      lastSeenId = id;
      setHeldId(id);
    },
    drop: () => setHeldId(null),
    /** Counts every reply there is now as seen. */
    skipToNewest: () => {
      lastSeenId = getNewestId?.() ?? 0;
    }
  };
}

/** Keeps track of whether the reader is at the bottom of a scroller, telling `setAtBottom` when that changes. */
function watchNearness(el: HTMLElement, setAtBottom: (atBottom: boolean) => void) {
  let isNear = true;
  setAtBottom(true);

  return {
    sync: () => {
      const next = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
      if (next !== isNear) {
        isNear = next;
        setAtBottom(next);
      }

      return next;
    },
    assume: () => {
      isNear = true;
      setAtBottom(true);
    }
  };
}

interface GlideOptions {
  isInstant: () => boolean;
  /** Whether to move at all, and the long reply to stop at if there is one. */
  findStop: () => { isFollowing: boolean; long?: { reply: HTMLElement; id: number } };
  topOf: (reply: HTMLElement) => number;
  hold: (id: number) => void;
  onStop: () => void;
}

/** Moves a scroller down, a frame at a time, to the bottom or to the reply it is to stop at. */
function createGlide(el: HTMLElement, { isInstant, findStop, topOf, hold, onStop }: GlideOptions) {
  let frame = 0;

  const step = () => {
    frame = 0;
    const { isFollowing, long } = findStop();
    if (!isFollowing) {
      onStop();

      return;
    }

    const bottom = el.scrollHeight - el.clientHeight;
    const top = long ? topOf(long.reply) : Infinity;
    // A reply whose first line is already above the view is not one to hold at.
    const limit = top >= el.scrollTop - 1 ? top : Infinity;
    const gap = Math.min(bottom, limit) - el.scrollTop;
    if (gap >= 0.5) {
      el.scrollTop += isInstant() ? gap : Math.max(1, gap * 0.16); // ease out: big gaps close fast, the last pixels glide
      frame = requestAnimationFrame(step);

      return;
    }

    if (long && bottom >= limit) {
      hold(long.id);
    }

    onStop();
  };

  return {
    step,
    schedule: () => {
      frame ||= requestAnimationFrame(step);
    },
    stop: () => {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
}

/** Moves a scroller towards its bottom, and keeps track of whether the reader is still there. */
export function createFollower(el: HTMLElement, options: FollowerOptions) {
  const isReduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let mode: Mode = 'following';
  // Late layout (highlighting, images) still counts as part of opening.
  const settledAt = options.ready ? performance.now() + 500 : Infinity;
  const isOpening = () => performance.now() < settledAt;
  const replyHold = createReplyHold(el, options);
  const nearness = watchNearness(el, options.setAtBottom);

  const hold = (id: number) => {
    mode = 'held';
    replyHold.take(id);
  };

  const unhold = () => {
    mode = 'following';
    replyHold.drop();
  };

  const glide = createGlide(el, {
    isInstant: () => isReduced || isOpening(),
    findStop: () => (mode === 'following' ? { isFollowing: true, long: isOpening() ? undefined : replyHold.findLong() } : { isFollowing: false }),
    topOf: replyHold.topOf,
    hold,
    onStop: nearness.sync
  });

  const kick = () => {
    if (isOpening()) {
      glide.stop();
      glide.step(); // now, not next frame, so the unscrolled position is never painted
    } else {
      glide.schedule();
    }
  };

  /** Goes to the newest content and follows from there. */
  const follow = () => {
    replyHold.skipToNewest();
    unhold();
    nearness.assume();
    kick();
  };

  return {
    kick,
    syncNear: nearness.sync,
    follow,
    release: () => {
      // A held view is already still, and stays held until the reader goes past it.
      if (mode === 'following') {
        mode = 'released';
      }

      nearness.sync();
    },
    onScroll: () => {
      if (nearness.sync() && (mode !== 'held' || replyHold.isPast())) {
        unhold();
      }
    },
    /** What the jump button does: a held view goes to the first line of the newest reply under it, if there is one. */
    jump: () => {
      const next = mode === 'held' ? replyHold.findNewer() : undefined;
      const top = next ? replyHold.topOf(next.reply) : Infinity;
      if (!next || top >= el.scrollHeight - el.clientHeight) {
        follow();

        return;
      }

      hold(next.id);
      el.scrollTo({ top, behavior: isReduced ? 'auto' : 'smooth' });
    },
    stop: glide.stop
  };
}
