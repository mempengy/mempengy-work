import { execFile } from 'node:child_process';
import { app, globalShortcut } from 'electron';
import { ComputerAccess } from '../computer/access';
import { cuaDriver } from '../computer/driver';
import { ControlLock } from '../computer/guard';
import { LiveComputer } from '../computer/live';
import { ComputerOverlay } from '../computer/overlay';
import { TimingLog } from '../computer/timing';
import { computerTools } from '../computer/tools';
import type { ThreadStore } from '../db';
import type { ComputerSessionState } from '../../shared/computer';
import type { Settings } from '../settings';
import type { Shutdown } from '../shutdown';
import type { WorkerStore } from '../workers/store';
import { thumbnail } from '../thumbnail';
import { broadcast } from '../push';

const STOP_COMPUTER = 'Control+Alt+Command+Escape';

export interface ComputerParts {
  settings: Settings;
  threads: ThreadStore;
  workers: WorkerStore;
  stopRun: (threadId: string) => void;
  shutdown: Shutdown;
}

export interface ComputerView {
  session: () => ComputerSessionState | null;
  showApp: () => void;
}

/** Computer use: macOS only, and a chat has it once the user allows it, or the setting does. */
export function createComputer({ settings, threads, workers, stopRun, shutdown }: ComputerParts) {
  shutdown.add('shortcuts', () => globalShortcut.unregisterAll());
  const access = new ComputerAccess({
    mode: () => settings.computerAccess,
    allowAlways: () => void settings.update({ computerAccess: 'always' }),
    isAllowedInChat: (id) => threads.isComputerAllowed(id),
    allowInChat: (id) => threads.allowComputer(id),
    appsAllowedInChat: (id) => threads.computerApps(id),
    allowAppsInChat: (id, apps) => threads.allowComputerApps(id, apps),
    isWorker: (id) => workers.isWorker(id)
  });
  let stopComputer = () => {};
  const driver = process.platform === 'darwin' ? cuaDriver() : null;
  const overlay = new ComputerOverlay(
    () => stopComputer(),
    () => settings.profile.personaName,
    async () => (driver ? driver.windows() : [])
  );
  const live = driver ? new LiveComputer(driver, (state) => broadcast('computer:session', state)) : null;
  const isTimed = !app.isPackaged || !!process.env['PENGY_COMPUTER_TIMING'];
  const timings = isTimed ? new TimingLog((line) => console.log(`[computer] ${line}`)) : null;
  const lock = new ControlLock((holder) => {
    live?.hold(holder);
    if (holder) {
      timings?.start();
    } else {
      timings?.finish();
    }

    // While a chat holds the computer, the pill's button and one shortcut stop it from whatever app is in front.
    stopComputer = holder ? () => stopRun(holder) : () => {};
    if (!holder) {
      overlay.hide();

      return globalShortcut.unregister(STOP_COMPUTER);
    }

    if (!globalShortcut.register(STOP_COMPUTER, () => stopRun(holder))) {
      console.warn(`[computer] The stop shortcut ${STOP_COMPUTER} is taken by another app.`);
    }
  });
  const tools = driver
    ? computerTools({
        driver,
        lock,
        isWorker: (id) => workers.isWorker(id),
        ownPid: process.pid,
        access: (id) => access.state(id),
        allowsApp: (id, app) => access.allowsApp(id, app),
        show: (step) => {
          void live?.note(step);

          return overlay.show(step);
        },
        thumbnail,
        onTiming: (call) => timings?.add(call)
      })
    : [];

  /** What the window shows of the computer: who holds it, and bringing the app worked in to the front. */
  const view: ComputerView = {
    session: () => live?.state ?? null,
    showApp: () => {
      const bundleId = live?.state?.window?.bundleId;
      if (bundleId) {
        execFile('open', ['-b', bundleId], (e) => e && console.warn('[computer] Could not show the app:', e.message));
      }
    }
  };

  return { tools, lock, access, view };
}
