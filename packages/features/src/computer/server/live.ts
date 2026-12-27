/**
 * Which window the chat that holds the computer is working in, for the banner and the live card. No Electron here, so it can be
 * tested.
 */
import type { ComputerSessionState, ComputerWindow } from '@mempengy/shared/features/computer/common/rules';
import type { ComputerDriver } from './driver';
import type { Step } from './overlay';

/** How often to check that the window is still there and on screen. */
const WATCH_MS = 700;

export class LiveComputer {
  private current: ComputerSessionState | null = null;
  private windowId: number | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private driver: Pick<ComputerDriver, 'apps' | 'windows'>,
    private onChange: (state: ComputerSessionState | null) => void,
    private watchMs = WATCH_MS
  ) {}

  get state(): ComputerSessionState | null {
    return this.current;
  }

  /** A chat took the computer, or let go of it. */
  hold(threadId: string | null): void {
    clearTimeout(this.timer);
    this.windowId = undefined;
    this.publish(threadId ? { threadId, doing: '' } : null);
  }

  /** What is about to be done, and in which window when it names one. */
  async note({ text, windowId }: Pick<Step, 'text' | 'windowId'>): Promise<void> {
    if (!this.current) {
      return;
    }

    this.publish({ ...this.current, doing: text });
    if (windowId !== undefined && windowId !== this.windowId) {
      this.windowId = windowId;
      await this.refresh();
    }
  }

  private async refresh(): Promise<void> {
    clearTimeout(this.timer);
    const windowId = this.windowId;
    if (windowId === undefined) {
      return;
    }

    try {
      const window = await this.describe(windowId);
      // Another window, or no holder, by the time the driver answered.
      if (windowId !== this.windowId || !this.current) {
        return;
      }

      this.publish({ ...this.current, window });
    } catch (e) {
      console.warn('[computer] Could not watch the window:', e);
    }

    if (windowId === this.windowId) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.refresh(), this.watchMs);
      this.timer.unref?.();
    }
  }

  /** Undefined once the window has closed. */
  private async describe(windowId: number): Promise<ComputerWindow | undefined> {
    const windows = await this.driver.windows();
    const window = windows.find((candidate) => candidate.windowId === windowId);
    if (!window) {
      return undefined;
    }

    const known = this.current?.window;
    let bundleId = known?.windowId === windowId ? known.bundleId : undefined;
    if (bundleId === undefined) {
      const apps = await this.driver.apps();
      bundleId = apps.find((app) => app.pid === window.pid)?.bundleId ?? '';
    }

    return { windowId, appName: window.appName, bundleId, isOnScreen: window.onScreen };
  }

  private publish(state: ComputerSessionState | null): void {
    if (JSON.stringify(state) === JSON.stringify(this.current)) {
      return;
    }

    this.current = state;
    this.onChange(state);
  }
}
