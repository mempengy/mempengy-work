/**
 * What stands between the agent and the desktop: which apps a chat has been allowed, which one chat holds the computer,
 * and the check that a call's window really belongs to the app it was approved for. No Electron here, so it can be tested.
 */
import { isOffLimitsApp } from '../../shared/computer';
import type { ComputerDriver, WindowInfo } from './driver';
import { theme } from '../../themes/active';

/** What each chat has been allowed, for as long as Mempengy is running. A tool records it, and it only runs once allowed. */
const grants = new Map<string, Set<string>>();

export const granted = (threadId: string | undefined, app: string): boolean => !!threadId && !!grants.get(threadId)?.has(app);

export function grant(threadId: string, app: string): void {
  const set = grants.get(threadId) ?? new Set<string>();
  set.add(app);
  grants.set(threadId, set);
}

/** One chat controls the computer at a time. */
export class ControlLock {
  private holder: string | null = null;
  /** Counts how often the computer was taken, so it differs from one turn to the next. */
  turn = 0;
  /** Why the holder may do nothing more until its turn ends. */
  private blockedBecause: string | null = null;
  constructor(private onChange: (threadId: string | null) => void = () => {}) {}

  acquire(threadId: string): void {
    if (this.holder === threadId) {
      if (this.blockedBecause) {
        throw new Error(this.blockedBecause);
      }

      return;
    }

    if (this.holder) {
      throw new Error('Another chat is using the computer. Wait for it to finish, or ask the user to stop it.');
    }

    this.holder = threadId;
    this.turn++;
    this.onChange(threadId);
  }

  /** Refuses everything else the holder tries in this turn. */
  block(reason: string): void {
    this.blockedBecause = reason;
  }

  release(threadId: string): void {
    if (this.holder !== threadId) {
      return;
    }

    this.holder = null;
    this.blockedBecause = null;
    this.onChange(null);
  }
}

/** The window a call names, if it still exists and belongs to the app the call names, and that app may be used. */
export async function targetWindow(
  driver: ComputerDriver,
  app: string,
  windowId: number,
  ownPid: number
): Promise<{ window: WindowInfo; appName: string; windows: WindowInfo[] }> {
  if (isOffLimitsApp(app)) {
    throw new Error(`${app || 'That app'} is off limits to computer use. Do not try another way round; tell the user.`);
  }

  const windows = await driver.windows();
  const window = windows.find((candidate) => candidate.windowId === windowId);
  if (!window) {
    throw new Error(`There is no window ${windowId} any more. Call computer_list again.`);
  }

  if (window.pid === ownPid) {
    throw new Error(`${theme.brand.shortName}’s own windows are off limits.`);
  }

  const apps = await driver.apps();
  const owner = apps.find((app) => app.pid === window.pid);
  if (owner?.bundleId !== app) {
    throw new Error(`Window ${windowId} does not belong to ${app}. Call computer_list again.`);
  }

  return { window, appName: owner.name, windows };
}

/** Key chords that act on the whole session (log out, lock, force quit), which an app would pass on to the system. */
export function systemChord(key: string, modifiers: string[] = []): boolean {
  const has = new Set(modifiers.map((modifier) => modifier.toLowerCase().replace('command', 'cmd').replace('control', 'ctrl').replace('alt', 'option')));
  const pressedKey = key.toLowerCase();
  if (!has.has('cmd')) {
    return false;
  }

  return (pressedKey === 'q' && (has.has('shift') || has.has('ctrl'))) || ((pressedKey === 'escape' || pressedKey === 'esc') && has.has('option'));
}

/** Menu commands that reach past the app: the Apple menu, quitting and ending the session, and Services, which runs other programs. */
const BLOCKED_MENU_ITEM = /^(quit|log ?out|shut ?down|restart|sleep|force quit|lock screen|services)\b/i;

export function blockedMenu(path: string[]): boolean {
  const top = path[0]?.trim() ?? '';

  return !top || /^(apple|\uF8FF)$/i.test(top) || path.some((item) => BLOCKED_MENU_ITEM.test(item.trim()));
}
