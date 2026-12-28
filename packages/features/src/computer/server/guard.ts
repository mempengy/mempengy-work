/**
 * What stands between the agent and the desktop: which apps a chat has been allowed, which one chat holds the computer,
 * and the check that a call's window really belongs to the app it was approved for. No Electron here, so it can be tested.
 */
import { isOffLimitsApp } from '@mempengy/shared/features/computer/common/rules';
import type { AppInfo, ComputerDriver, WindowInfo } from './driver';
import { theme } from '@mempengy/shared/feature-api/shared';

/** What each chat has been allowed, for as long as its user's computer tools exist. A tool records it, and it only runs once allowed. */
export class AppGrants {
  private readonly appsByChat = new Map<string, Set<string>>();

  granted(threadId: string | undefined, app: string): boolean {
    return !!threadId && !!this.appsByChat.get(threadId)?.has(app);
  }

  grant(threadId: string, app: string): void {
    const apps = this.appsByChat.get(threadId) ?? new Set<string>();
    apps.add(app);
    this.appsByChat.set(threadId, apps);
  }
}

/** One chat controls the computer at a time. */
export class ControlLock {
  private holder: string | null = null;
  /** Counts how often the computer was taken, so it differs from one turn to the next. */
  turn = 0;
  /** Why the holder may do nothing more until its turn ends. */
  private blockedBecause: string | null = null;
  private isClosed = false;
  constructor(private onChange: (threadId: string | null) => void = () => {}) {}

  /** Whether a chat has the computer. */
  get isHeld(): boolean {
    return this.holder !== null;
  }

  /** Lets go of the computer for good: nothing takes it through this lock again. */
  close(): void {
    this.isClosed = true;
    if (this.holder) {
      this.release(this.holder);
    }
  }

  acquire(threadId: string): void {
    if (this.isClosed) {
      throw new Error('Computer use has stopped.');
    }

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

const offLimits = (app: string) => new Error(`${app || 'That app'} is off limits to computer use. Do not try another way round; tell the user.`);

const isSameText = (first: string, second: string) => first.trim().toLowerCase() === second.trim().toLowerCase();

/**
 * The bundle id of the app a call asks to open. The model is asked for the id but sometimes gives the name, which is taken when it
 * can mean one app only. What matches nothing is given back as it is, for the system to look up.
 */
export function bundleIdOf(asked: string, apps: AppInfo[]): string {
  const withId = apps.find((app) => isSameText(app.bundleId, asked));
  if (withId) {
    return withId.bundleId;
  }

  const ids = [...new Set(apps.filter((app) => app.bundleId && isSameText(app.name, asked)).map((app) => app.bundleId))];
  if (ids.length > 1) {
    throw new Error(`Several apps are called ${asked}: ${ids.join(', ')}. Give the bundle id.`);
  }

  return ids[0] ?? asked;
}

/**
 * The window a call names, if it still exists and belongs to the app the call names, by bundle id or by name. What the app may do
 * goes by the `bundleId` given back, never by what the call said: a name says nothing about risk.
 */
export async function targetWindow(
  driver: ComputerDriver,
  app: string,
  windowId: number,
  ownPid: number
): Promise<{ window: WindowInfo; appName: string; bundleId: string; windows: WindowInfo[] }> {
  if (isOffLimitsApp(app)) {
    throw offLimits(app);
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
  if (!owner || (!isSameText(owner.bundleId, app) && !isSameText(owner.name, app))) {
    throw new Error(`Window ${windowId} does not belong to ${app}. Call computer_list again.`);
  }

  if (isOffLimitsApp(owner.bundleId)) {
    throw offLimits(app);
  }

  return { window, appName: owner.name, bundleId: owner.bundleId, windows };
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
