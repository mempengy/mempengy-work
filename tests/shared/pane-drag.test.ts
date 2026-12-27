import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeTearOutBounds,
  getDragEndPoint,
  isPointInsideRect,
  isPointOutsideAllRects,
  parsePaneDrag,
  resolveDropAction,
  serializePaneDrag,
  shouldCloseSourcePane,
  toSplitDirection
} from '../../src/shared/pane-drag';

test('serializePaneDrag and parsePaneDrag round-trip valid payloads', () => {
  const payload = {
    threadId: 'thread-123',
    sourceWindowId: 2,
    sourcePaneId: 'pane-a',
    sourceType: 'pane' as const,
    isCopy: true
  };
  const encoded = serializePaneDrag(payload);
  assert.deepEqual(parsePaneDrag(encoded), payload);
});

test('parsePaneDrag rejects malformed or incomplete payloads', () => {
  assert.equal(parsePaneDrag(''), null);
  assert.equal(parsePaneDrag('{bad json'), null);
  assert.equal(parsePaneDrag(JSON.stringify({ sourceType: 'other', sourceWindowId: 1, threadId: null, sourcePaneId: null })), null);
  assert.equal(parsePaneDrag(JSON.stringify({ sourceType: 'sidebar', sourceWindowId: '1', threadId: null, sourcePaneId: null })), null);
  assert.equal(parsePaneDrag(JSON.stringify({ sourceType: 'sidebar', sourceWindowId: 1, threadId: 42, sourcePaneId: null })), null);
});

test('drag end preserves the release point on another display and falls back when coordinates are missing', () => {
  assert.deepEqual(getDragEndPoint({ screenX: -300, screenY: 0 }), { x: -300, y: 0 });
  assert.equal(getDragEndPoint({ screenX: 0, screenY: 0 }), undefined);
  assert.equal(getDragEndPoint({ screenX: NaN, screenY: 10 }), undefined);
});

test('isPointInsideRect and isPointOutsideAllRects check window containment', () => {
  const rectA = { x: 0, y: 0, width: 800, height: 600 };
  const rectB = { x: 900, y: 100, width: 500, height: 400 };
  assert.equal(isPointInsideRect({ x: 400, y: 300 }, rectA), true);
  assert.equal(isPointInsideRect({ x: 850, y: 300 }, rectA), false);
  assert.equal(isPointOutsideAllRects({ x: 850, y: 300 }, [rectA, rectB]), true);
  assert.equal(isPointOutsideAllRects({ x: 1000, y: 200 }, [rectA, rectB]), false);
});

test('computeTearOutBounds centers on cursor and clamps to work area', () => {
  const workArea = { x: 0, y: 25, width: 1440, height: 875 };
  const centered = computeTearOutBounds({ x: 720, y: 200 }, workArea, { width: 900, height: 600 });
  assert.deepEqual(centered, { x: 270, y: 176, width: 900, height: 600 });

  const clampedRight = computeTearOutBounds({ x: 1430, y: 890 }, workArea, { width: 900, height: 600 });
  assert.equal(clampedRight.x, 540);
  assert.equal(clampedRight.y, 300);

  const clampedLeft = computeTearOutBounds({ x: -20, y: 0 }, workArea, { width: 900, height: 600 });
  assert.equal(clampedLeft.x, 0);
  assert.equal(clampedLeft.y, 25);
});

test('toSplitDirection maps Dockview drop edges and leaves center as null', () => {
  assert.equal(toSplitDirection('left'), 'left');
  assert.equal(toSplitDirection('right'), 'right');
  assert.equal(toSplitDirection('top'), 'above');
  assert.equal(toSplitDirection('bottom'), 'below');
  assert.equal(toSplitDirection('center'), null);
  assert.equal(toSplitDirection('within'), null);
});

test('resolveDropAction routes noop, replace, and split correctly', () => {
  const fromPane = { threadId: 't1', sourceWindowId: 1, sourcePaneId: 'p1', sourceType: 'pane' as const };
  assert.equal(resolveDropAction(fromPane, 1, 'p1', 'left'), 'noop');
  assert.equal(resolveDropAction(fromPane, 1, 'p2', 'center'), 'replace');
  assert.equal(resolveDropAction(fromPane, 1, 'p2', 'right'), 'split');
  assert.equal(resolveDropAction(fromPane, 2, 'p1', 'top'), 'split');

  const fromSidebar = { threadId: 't2', sourceWindowId: 1, sourcePaneId: null, sourceType: 'sidebar' as const };
  assert.equal(resolveDropAction(fromSidebar, 1, 'p1', 'center'), 'replace');
  assert.equal(resolveDropAction(fromSidebar, 1, 'p1', 'bottom'), 'split');
});

test('shouldCloseSourcePane closes only moved pane drags', () => {
  const paneMove = { threadId: 't1', sourceWindowId: 1, sourcePaneId: 'p1', sourceType: 'pane' as const };
  const sidebarDrag = { threadId: 't1', sourceWindowId: 1, sourcePaneId: null, sourceType: 'sidebar' as const };
  assert.equal(shouldCloseSourcePane(paneMove, false), true);
  assert.equal(shouldCloseSourcePane(paneMove, true), false);
  assert.equal(shouldCloseSourcePane(sidebarDrag, false), false);
});
