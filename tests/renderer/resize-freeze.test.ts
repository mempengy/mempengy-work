import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createResizeFreeze, type Still } from '../../src/renderer/src/components/rightpane/resize-freeze';
import type { Bounds } from '../../src/renderer/src/lib/format';

/** Drives the controller with a fake view; captures and waits resolve only when `flush` is called. */
function setup(captureFails = false) {
  const log: string[] = [];
  let still: Still | null = null;
  let queue: (() => void)[] = [];
  const later = <T>(value: T) => new Promise<T>((r) => queue.push(() => r(value)));
  const freeze = createResizeFreeze({
    capture: (size) => {
      log.push(size ? `capture ${size.width}` : 'capture');

      return captureFails ? Promise.reject(new Error('no')) : later(size ? `new ${size.width}` : 'old');
    },
    bounds: (b: Bounds | null) => log.push(b ? `bounds ${b.width}` : 'hide'),
    show: (s) => {
      still = s;
      log.push(s ? `show ${s.src}${s.blurred ? ' blurred' : ''}` : 'clear');
    },
    wait: () => later(undefined)
  });
  const tick = (width: number, o: { dragging?: boolean; intent?: boolean; visible?: boolean } = {}) =>
    freeze.tick({ rect: { x: 0, y: 0, width, height: 500 } as DOMRect, visible: o.visible ?? true, dragging: o.dragging ?? false, intent: o.intent ?? false });
  const flush = async () => {
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setImmediate(r));
      const q = queue;
      queue = [];
      q.forEach((f) => f());
    }
  };

  return { log, tick, flush, freeze, still: () => still, take: () => log.splice(0) };
}

test('reports the slot once while nothing changes', () => {
  const t = setup();
  t.tick(600);
  t.tick(600);
  assert.deepEqual(t.log, ['bounds 600']);
});

test('a drag swaps in a picture, blurs it once the size changes, and reveals the new layout', async () => {
  const t = setup();
  t.tick(600, { intent: true });
  assert.deepEqual(t.take(), ['capture', 'bounds 600']);
  t.tick(600, { dragging: true });
  await t.flush();
  assert.deepEqual(t.take(), ['show old', 'hide']);
  t.tick(450, { dragging: true });
  t.tick(400, { dragging: true });
  assert.deepEqual(t.take(), ['show old blurred']);
  t.tick(400);
  await t.flush();
  assert.deepEqual(t.take(), ['capture 400', 'show new 400 blurred', 'show new 400', 'bounds 400', 'clear']);
});

test('pressing the divider without resizing neither blurs nor reloads the picture', async () => {
  const t = setup();
  t.tick(600);
  t.tick(600, { dragging: true });
  await t.flush();
  t.take();
  t.tick(600);
  await t.flush();
  assert.deepEqual(t.take(), ['bounds 600', 'clear']);
});

test('a click released before the picture is ready leaves the view alone', async () => {
  const t = setup();
  t.tick(600);
  t.tick(600, { dragging: true });
  t.tick(600);
  await t.flush();
  assert.deepEqual(t.log, ['bounds 600', 'capture']);
});

test('grabbing again while settling stays on the picture', async () => {
  const t = setup();
  t.tick(600);
  t.tick(600, { dragging: true });
  await t.flush();
  t.tick(400, { dragging: true });
  t.tick(400); // released: the new capture is in flight
  t.take();
  t.tick(380, { dragging: true });
  await t.flush();
  assert.deepEqual(t.take(), ['hide']);
  assert.equal(t.still()?.src, 'old');
  t.tick(380);
  await t.flush();
  assert.equal(t.take().at(-2), 'bounds 380');
});

test('a failed capture still hides the view for the drag and brings it back', async () => {
  const t = setup(true);
  t.tick(600);
  t.tick(600, { dragging: true });
  await t.flush();
  t.tick(400, { dragging: true });
  t.tick(400);
  await t.flush();
  assert.deepEqual(t.log, ['bounds 600', 'capture', 'hide', 'bounds 400']);
  assert.equal(t.still(), null);
});

test('an overlay or a disposed slot drops the picture and hides the view', async () => {
  const t = setup();
  t.tick(600);
  t.tick(600, { dragging: true });
  await t.flush();
  t.take();
  t.tick(600, { visible: false });
  assert.deepEqual(t.take(), ['clear']); // already hidden
  t.tick(600);
  t.take();
  t.freeze.dispose();
  assert.deepEqual(t.take(), ['hide']);
});
