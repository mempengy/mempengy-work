/**
 * What the user sees while a chat controls the computer: a pill at the top of the screen with a Stop button, and the agent's own
 * cursor moving to each target.
 */
import { createRequire } from 'node:module';
import type * as Electron from 'electron';
import { theme } from '@mempengy/shared/feature-api/shared';
import type { BrowserWindow } from 'electron';
import { STOP_KEYS } from '@mempengy/shared/features/computer/common/rules';
import { AGENT_CURSOR_COLOR } from '@mempengy/feature-api/main';
import { WindowCursor, type CursorAim } from './cursor';
import { openCursorWindow } from './cursor-window';
import type { WindowInfo } from './driver';
import { floating, page } from './floating';

const nodeRequire = createRequire(import.meta.url);

/** What is being done, for the pill and the cursor's label. A step in no one window leaves the cursor where it is. */
export type Step = { text: string; windowId?: undefined } | CursorAim;

const PILL = `<body style="margin:0;overflow:hidden;font:500 13px -apple-system,system-ui;display:flex;justify-content:center">
<div style="display:flex;align-items:center;gap:10px;height:36px;margin-top:4px;padding:0 6px 0 14px;background:${theme.colors.cursor.label};color:${theme.colors.cursor.onLabel};border-radius:18px;max-width:100%">
<span style="width:8px;height:8px;border-radius:50%;background:${AGENT_CURSOR_COLOR};flex:none"></span>
<span id=t style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></span>
<a href="https://stop.invalid/" style="flex:none;color:${theme.colors.cursor.label};background:${theme.colors.cursor.onLabel};border-radius:13px;padding:4px 10px;text-decoration:none;cursor:default">Stop ${STOP_KEYS}</a>
</div></body>`;

export class ComputerOverlay {
  private pill: Promise<BrowserWindow> | null = null;
  private cursor: Promise<WindowCursor> | null = null;

  constructor(
    private onStop: () => void,
    private name: () => string,
    private listWindows: () => Promise<WindowInfo[]>
  ) {}

  async show(step: Step): Promise<void> {
    const pill = await (this.pill ??= this.openPill());
    if (pill.isDestroyed()) {
      return;
    }

    await pill.webContents.executeJavaScript(`t.textContent = ${JSON.stringify(`${this.name()}: ${step.text}`)}`);
    // Let go of while the pill was drawn.
    if (pill.isDestroyed()) {
      return;
    }

    if (step.windowId === undefined) {
      const cursor = await this.cursor;
      cursor?.setLabel(step.text);

      return;
    }

    const cursor = await (this.cursor ??= openCursorWindow().then((surface) => new WindowCursor(surface, this.listWindows)));
    await cursor.show(step);
  }

  hide(): void {
    void this.pill?.then((window) => !window.isDestroyed() && window.destroy());
    void this.cursor?.then((cursor) => cursor.close());
    this.cursor = null;
    this.pill = null;
  }

  private async openPill(): Promise<BrowserWindow> {
    const electron = nodeRequire('electron') as typeof Electron;
    const area = electron.screen.getPrimaryDisplay().workArea;
    const width = Math.min(460, area.width);
    const window = floating({ x: Math.round(area.x + (area.width - width) / 2), y: area.y, width, height: 46 });
    window.setAlwaysOnTop(true, 'screen-saver');
    window.webContents.on('will-navigate', (e) => {
      e.preventDefault();
      this.onStop();
    });
    await window.loadURL(page(PILL));
    window.showInactive();

    return window;
  }
}
