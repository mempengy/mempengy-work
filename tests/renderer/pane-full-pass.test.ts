// What the full pass of split panes changed: quotes per pane, comments in step across panes, and lists drawn per pane.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

const createStorage = () => {
  const stored = new Map<string, string>();

  return {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key)
  };
};

/** What the main process has as each document's comments. */
const savedComments = new Map<string, unknown[]>();
let listCalls = 0;

Object.assign(globalThis, {
  innerWidth: 1600,
  addEventListener: () => {},
  localStorage: createStorage(),
  sessionStorage: createStorage(),
  window: {
    pengy: {
      invoke: async (channel: string, chat: string, docId: number) => {
        if (channel === 'comments:list') {
          listCalls++;

          return savedComments.get(`${chat}:${docId}`) ?? [];
        }

        return undefined;
      }
    }
  }
});

const { openPanes, readPaneState, writePaneState } = await import('../../src/renderer/src/state/pane-workspace');
const { composerKeyFor, composerKeyOf } = await import('../../src/renderer/src/pane-context');
const { addQuote, quotesOf } = await import('../../src/renderer/src/quotes');
const { createCommentsStore } = await import('../../src/renderer/src/components/comments/store');

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  openPanes.value = [];
});

test('a composer is known by its pane and chat, and keeps its pane when the chat is made', () => {
  assert.notEqual(composerKeyOf('left', 'alpha'), composerKeyOf('right', 'alpha'));
  assert.equal(composerKeyFor(composerKeyOf('left', null), 'made'), composerKeyOf('left', 'made'));
});

test('a quote is added to the box of one pane only, goes with a moved pane, and is let go when the pane closes', () => {
  openPanes.value = [
    { paneId: 'left', threadId: 'alpha' },
    { paneId: 'right', threadId: 'alpha' }
  ];
  addQuote(composerKeyOf('left', 'alpha'), 'a passage');
  assert.equal(quotesOf(composerKeyOf('left', 'alpha')).length, 1);
  assert.equal(quotesOf(composerKeyOf('right', 'alpha')).length, 0);

  writePaneState('moved', JSON.parse(JSON.stringify(readPaneState('left'))));
  assert.deepEqual(
    quotesOf(composerKeyOf('moved', 'alpha')).map((quote) => quote.text),
    ['a passage']
  );

  openPanes.value = [{ paneId: 'right', threadId: 'alpha' }];
  assert.equal(quotesOf(composerKeyOf('left', 'alpha')).length, 0);
});

test('a comment added in one pane shows in another pane on the same document, and only there', async () => {
  const left = createCommentsStore('left');
  const right = createCommentsStore('right');
  const elsewhere = createCommentsStore('elsewhere');
  const stops = [left, right, elsewhere].map((store) => store.listenToOtherPanes());

  savedComments.set('alpha:7', []);
  savedComments.set('beta:9', []);
  await Promise.all([left.loadComments('alpha', 7), right.loadComments('alpha', 7), elsewhere.loadComments('beta', 9)]);

  const added = { id: 1, docId: 7, parentId: null, resolved: false };
  savedComments.set('alpha:7', [added]);
  listCalls = 0;
  await left.loadComments('alpha', 7);
  await settle();

  assert.deepEqual(right.comments.value, [added]);
  assert.deepEqual(elsewhere.comments.value, []);
  // The other pane finds it changed and tells the first, which finds nothing new: the telling stops there.
  assert.equal(listCalls, 3);

  for (const stop of stops) {
    stop();
  }
});

test('a full-width right pane stays full width when the sidebar is closed and opened again', async () => {
  const { isPaneFullWidth, setPaneFullWidth, setSidebarOpen } = await import('../../src/renderer/src/layout');
  const { topLeftPaneId } = await import('../../src/renderer/src/state/pane-workspace');
  openPanes.value = [{ paneId: 'only', threadId: 'wide' }];
  topLeftPaneId.value = 'only';
  setPaneFullWidth('wide', true, 'only');
  setSidebarOpen(false);
  setSidebarOpen(true);
  assert.equal(isPaneFullWidth('wide', 'only'), true);
});
