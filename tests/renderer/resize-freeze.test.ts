import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createResizeFreeze, type Still } from '../../src/renderer/src/components/rightpane/resize-freeze';
import type { Bounds } from '../../src/renderer/src/lib/format';

/** Drives the controller with a fake view; captures and waits resolve only when `flush` is called. */
function setup(captureFails = false) {
  const log: string[] = [];
  let still: Still | null = null;
  let queue: (() => void)[] = [];
  const later = <Value>(value: Value) => new Promise<Value>((resolve) => queue.push(() => resolve(value)));
  const freeze = createResizeFreeze({
    capture: (size) => {
      log.push(size ? `capture ${size.width}` : 'capture');

      return captureFails ? Promise.reject(new Error('no')) : later(size ? `new ${size.width}` : 'old');
    },
    bounds: (entry: Bounds | null) => log.push(entry ? `bounds ${entry.width}` : 'hide'),
    show: (shot) => {
      still = shot;
      log.push(shot ? `show ${shot.src}${shot.blurred ? ' blurred' : ''}` : 'clear');
    },
    wait: () => later(undefined)
  });
  const tick = (width: number, options: { dragging?: boolean; intent?: boolean; visible?: boolean } = {}) =>
    freeze.tick({
      rect: { x: 0, y: 0, width, height: 500 } as DOMRect,
      visible: options.visible ?? true,
      dragging: options.dragging ?? false,
      intent: options.intent ?? false
    });
  const flush = async () => {
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      const pending = queue;
      queue = [];
      pending.forEach((run) => run());
    }
  };

  return { log, tick, flush, freeze, still: () => still, take: () => log.splice(0) };
}

test('reports the slot once while nothing changes', () => {
  const harness = setup();
  harness.tick(600);
  harness.tick(600);
  assert.deepEqual(harness.log, ['bounds 600']);
});

test('a drag swaps in a picture, blurs it once the size changes, and reveals the new layout', async () => {
  const harness = setup();
  harness.tick(600, { intent: true });
  assert.deepEqual(harness.take(), ['capture', 'bounds 600']);
  harness.tick(600, { dragging: true });
  await harness.flush();
  assert.deepEqual(harness.take(), ['show old', 'hide']);
  harness.tick(450, { dragging: true });
  harness.tick(400, { dragging: true });
  assert.deepEqual(harness.take(), ['show old blurred']);
  harness.tick(400);
  await harness.flush();
  assert.deepEqual(harness.take(), ['capture 400', 'show new 400 blurred', 'show new 400', 'bounds 400', 'clear']);
});

test('pressing the divider without resizing neither blurs nor reloads the picture', async () => {
  const harness = setup();
  harness.tick(600);
  harness.tick(600, { dragging: true });
  await harness.flush();
  harness.take();
  harness.tick(600);
  await harness.flush();
  assert.deepEqual(harness.take(), ['bounds 600', 'clear']);
});

test('a click released before the picture is ready leaves the view alone', async () => {
  const harness = setup();
  harness.tick(600);
  harness.tick(600, { dragging: true });
  harness.tick(600);
  await harness.flush();
  assert.deepEqual(harness.log, ['bounds 600', 'capture']);
});

test('grabbing again while settling stays on the picture', async () => {
  const harness = setup();
  harness.tick(600);
  harness.tick(600, { dragging: true });
  await harness.flush();
  harness.tick(400, { dragging: true });
  harness.tick(400); // released: the new capture is in flight
  harness.take();
  harness.tick(380, { dragging: true });
  await harness.flush();
  assert.deepEqual(harness.take(), ['hide']);
  assert.equal(harness.still()?.src, 'old');
  harness.tick(380);
  await harness.flush();
  assert.equal(harness.take().at(-2), 'bounds 380');
});

test('a failed capture still hides the view for the drag and brings it back', async () => {
  const harness = setup(true);
  harness.tick(600);
  harness.tick(600, { dragging: true });
  await harness.flush();
  harness.tick(400, { dragging: true });
  harness.tick(400);
  await harness.flush();
  assert.deepEqual(harness.log, ['bounds 600', 'capture', 'hide', 'bounds 400']);
  assert.equal(harness.still(), null);
});

test('an overlay or a disposed slot drops the picture and hides the view', async () => {
  const harness = setup();
  harness.tick(600);
  harness.tick(600, { dragging: true });
  await harness.flush();
  harness.take();
  harness.tick(600, { visible: false });
  assert.deepEqual(harness.take(), ['clear']); // already hidden
  harness.tick(600);
  harness.take();
  harness.freeze.dispose();
  assert.deepEqual(harness.take(), ['hide']);
});
