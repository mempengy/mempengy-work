// Run: npm test
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createFollower } from '../../src/renderer/src/components/ui/follower';

const VIEW_HEIGHT = 500;

/** A scroller with just the layout the follower reads: a content height, and replies at given places in it. */
function createChat(context: TestContext) {
  let clock = 0;
  let scrollTop = 0;
  let contentHeight = VIEW_HEIGHT;
  let frames: (() => void)[] = [];
  const replies: { id: number; top: number; height: number }[] = [];
  const view = { heldId: null as number | null, newestId: 1, coverHeight: 0 };

  Object.assign(globalThis, {
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
    cancelAnimationFrame: () => {}
  });
  context.mock.method(performance, 'now', () => clock);

  const clamp = (value: number) => Math.max(0, Math.min(value, contentHeight - VIEW_HEIGHT));
  const el = {
    clientHeight: VIEW_HEIGHT,
    get scrollHeight() {
      return contentHeight;
    },
    get scrollTop() {
      return scrollTop;
    },
    set scrollTop(value: number) {
      scrollTop = clamp(value);
    },
    scrollTo: ({ top }: { top: number }) => (scrollTop = clamp(top)),
    getBoundingClientRect: () => ({ top: 0 }),
    querySelector: () => ({ offsetHeight: view.coverHeight }),
    querySelectorAll: () =>
      replies.map((reply) => ({
        getAttribute: () => String(reply.id),
        getBoundingClientRect: () => ({ top: reply.top - scrollTop, height: reply.height })
      }))
  };

  const follower = createFollower(el as unknown as HTMLElement, {
    ready: true,
    getNewestId: () => view.newestId,
    setAtBottom: () => {},
    setHeldId: (heldId) => (view.heldId = heldId)
  });
  clock = 1000; // past the opening

  const settle = () => {
    follower.kick();
    while (frames.length) {
      const due = frames;
      frames = [];
      due.forEach((frame) => frame());
    }
  };

  return {
    el,
    follower,
    view,
    settle,
    /** Adds a block under the others and lets the follower catch up with it. */
    add(height: number, isReply = false) {
      view.newestId += 1;
      if (isReply) {
        replies.push({ id: view.newestId, top: contentHeight, height });
      }

      contentHeight += height;
      settle();

      return contentHeight - height;
    },
    /** A scroll by the reader, and the event it fires. */
    scrollBy(distance: number) {
      el.scrollTop += distance;
      if (distance < 0) {
        follower.release();
      }

      follower.onScroll();
    }
  };
}

const atBottom = (el: { scrollTop: number; scrollHeight: number }) => el.scrollHeight - VIEW_HEIGHT - el.scrollTop < 1;

/** Easing stops within half a pixel of where it is going. */
const assertNear = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.5, `${actual} is not ${expected}`);

test('follows short replies and tool calls', (context) => {
  const chat = createChat(context);
  chat.add(100, true);
  chat.add(600);
  assert.ok(atBottom(chat.el));
  assert.equal(chat.view.heldId, null);
});

test('holds at the first line of a long reply, through what comes after it', (context) => {
  const chat = createChat(context);
  const top = chat.add(900, true);
  assertNear(chat.el.scrollTop, top - 16);
  assert.equal(chat.view.heldId, 2);

  chat.add(300);
  assertNear(chat.el.scrollTop, top - 16);
});

test('holds a reply under what covers the top of the view', (context) => {
  const chat = createChat(context);
  chat.view.coverHeight = 100;
  const top = chat.add(900, true);
  assertNear(chat.el.scrollTop, top - 116);
});

test('stays held on the scroll event of its own last step, even near the bottom', (context) => {
  const chat = createChat(context);
  const top = chat.add(VIEW_HEIGHT, true);
  chat.follower.onScroll();
  chat.add(300);
  assertNear(chat.el.scrollTop, top - 16);
});

test('follows again once the reader scrolls past the hold to the bottom, without holding that reply twice', (context) => {
  const chat = createChat(context);
  chat.add(900, true);
  chat.scrollBy(2000);
  assert.equal(chat.view.heldId, null);

  chat.add(300);
  assert.ok(atBottom(chat.el));
});

test('following from a jump or a sent message goes to the bottom', (context) => {
  const chat = createChat(context);
  chat.add(900, true);
  chat.follower.follow();
  chat.settle();
  assert.ok(atBottom(chat.el));
});

test('scrolling up while held keeps the view still, and coming back down follows', (context) => {
  const chat = createChat(context);
  chat.add(900, true);
  chat.scrollBy(-200);
  const top = chat.el.scrollTop;
  chat.add(300);
  assert.equal(chat.el.scrollTop, top);

  chat.scrollBy(2000);
  chat.add(100);
  assert.ok(atBottom(chat.el));
});

test('a jump goes to the first line of a newer long reply, and holds there', (context) => {
  const chat = createChat(context);
  chat.add(900, true);
  chat.add(300);
  const top = chat.add(800, true);
  chat.follower.jump();
  assertNear(chat.el.scrollTop, top - 16);
  assert.equal(chat.view.heldId, 4);
});

test('a jump to a newer short reply goes to the bottom', (context) => {
  const chat = createChat(context);
  chat.add(900, true);
  chat.add(100, true);
  chat.follower.jump();
  chat.settle();
  assert.ok(atBottom(chat.el));
  assert.equal(chat.view.heldId, null);
});

test('follows a short reply and its tool calls, then holds at a long conclusion', (context) => {
  const chat = createChat(context);
  chat.add(100);
  chat.add(150, true);
  chat.add(100);
  chat.add(600);
  assert.ok(atBottom(chat.el));
  assert.equal(chat.view.heldId, null);

  const top = chat.add(900, true);
  assertNear(chat.el.scrollTop, top - 16);
  assert.equal(chat.view.heldId, 6);
});
