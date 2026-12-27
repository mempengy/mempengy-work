// Browser tabs across split panes and windows. Electron is stood in for: only where each page is put matters here.
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BrowserWindow } from 'electron';

const ELECTRON = `
import { EventEmitter } from 'node:events';
export class WebContentsView {
  isVisible = false;
  webContents = Object.assign(new EventEmitter(), {
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    getTitle: () => '', getURL: () => '', isLoading: () => false, isDestroyed: () => false, close: () => {}, setWindowOpenHandler: () => {}
  });
  setVisible(isVisible) { this.isVisible = isVisible; }
  setBounds() {}
}
export const session = {};
export const app = {};
export const nativeImage = {};
export const net = {};
export const protocol = {};
export default {};
`;
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === 'electron' ? { url: `data:text/javascript,${encodeURIComponent(ELECTRON)}`, format: 'module', shortCircuit: true } : next(specifier, context)
});

const { BrowserManager } = await import('@mempengy/features/browser/server/manager');

const BOUNDS = { x: 0, y: 0, width: 400, height: 300 };

function createFakeWindow() {
  const views = new Set<unknown>();

  return {
    views,
    isDestroyed: () => false,
    contentView: { addChildView: (view: unknown) => views.add(view), removeChildView: (view: unknown) => views.delete(view) }
  };
}

function openTwoTabs() {
  const first = createFakeWindow();
  const second = createFakeWindow();
  const [firstWindow, secondWindow] = [first, second] as unknown as BrowserWindow[];
  const manager = new BrowserManager(firstWindow, () => {}, { allowLocal: true });
  manager.open('left', 'tab-left');
  manager.open('right', 'tab-right');
  const viewOf = (id: string) => manager.service(id)!.view as unknown as { isVisible: boolean };

  return { manager, first, second, firstWindow, secondWindow, viewOf };
}

test('two split panes each show their own tab', () => {
  const { manager, viewOf } = openTwoTabs();
  manager.setBounds('tab-left', BOUNDS);
  manager.setBounds('tab-right', BOUNDS);
  assert.ok(viewOf('tab-left').isVisible && viewOf('tab-right').isVisible);
  manager.setBounds('tab-left', null);
  assert.ok(!viewOf('tab-left').isVisible && viewOf('tab-right').isVisible);
});

test('a tab goes to the window that shows it, and the window it left cannot hide it', () => {
  const { manager, first, second, firstWindow, secondWindow, viewOf } = openTwoTabs();
  manager.setBounds('tab-left', BOUNDS, firstWindow);
  manager.setBounds('tab-left', BOUNDS, secondWindow);
  assert.ok(second.views.has(viewOf('tab-left')) && !first.views.has(viewOf('tab-left')));
  manager.setBounds('tab-left', null, firstWindow);
  assert.ok(viewOf('tab-left').isVisible);
});

test('closing the first window keeps its tabs, and new ones open in the window that is left', () => {
  const { manager, first, second, firstWindow, secondWindow, viewOf } = openTwoTabs();
  manager.setBounds('tab-left', BOUNDS, firstWindow);
  manager.leaveWindow(firstWindow, secondWindow);
  manager.open('left', 'tab-new');
  assert.equal(first.views.size, 0);
  assert.equal(second.views.size, 3);
  assert.ok(!viewOf('tab-left').isVisible);
});

test('loading a window anew hides only the tabs it was showing', () => {
  const { manager, firstWindow, secondWindow, viewOf } = openTwoTabs();
  manager.setBounds('tab-left', BOUNDS, firstWindow);
  manager.setBounds('tab-right', BOUNDS, secondWindow);
  manager.hideIn(firstWindow);
  assert.ok(!viewOf('tab-left').isVisible && viewOf('tab-right').isVisible);
});
