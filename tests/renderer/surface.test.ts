import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { renderSurface, supportsNativeCapture } from '../../src/renderer/src/surface';

const hadWindow = 'window' in globalThis;
const originalWindow: unknown = Reflect.get(globalThis, 'window');

function setWindow(value: unknown) {
  Reflect.set(globalThis, 'window', value);
}

afterEach(() => {
  if (!hadWindow) {
    Reflect.deleteProperty(globalThis, 'window');
  } else {
    setWindow(originalWindow);
  }
});

describe('renderer surface detection', () => {
  it('returns preview and disables native capture when window.pengy is absent', () => {
    setWindow({});
    assert.equal(renderSurface(), 'preview');
    assert.equal(supportsNativeCapture(), false);
  });

  it('returns web and disables native capture when served by mempengy-server', () => {
    setWindow({ pengy: { surface: 'web' } });
    assert.equal(renderSurface(), 'web');
    assert.equal(supportsNativeCapture(), false);
  });

  it('returns electron and enables native capture inside the desktop app', () => {
    setWindow({ pengy: { surface: 'electron' } });
    assert.equal(renderSurface(), 'electron');
    assert.equal(supportsNativeCapture(), true);
  });
});
