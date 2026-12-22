import { globalShortcut, nativeImage } from 'electron';
import { ComputerAccess } from '../computer/access';
import { cuaDriver } from '../computer/driver';
import { ControlLock } from '../computer/guard';
import { ComputerOverlay } from '../computer/overlay';
import { computerTools } from '../computer/tools';
import type { ThreadStore } from '../db';
import type { Settings } from '../settings';
import type { Shutdown } from '../shutdown';
import type { WorkerStore } from '../workers/store';

const STOP_COMPUTER = 'Control+Alt+Command+Escape';

/** A small JPEG of a screenshot, for the transcript. */
function thumbnail(base64: string): string | undefined {
  const image = nativeImage.createFromBuffer(Buffer.from(base64, 'base64'));

  return image.isEmpty()
    ? undefined
    : `data:image/jpeg;base64,${image
        .resize({ width: Math.min(360, image.getSize().width) })
        .toJPEG(70)
        .toString('base64')}`;
}

export interface ComputerParts {
  settings: Settings;
  threads: ThreadStore;
  workers: WorkerStore;
  stopRun: (threadId: string) => void;
  shutdown: Shutdown;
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
    driver ? () => driver.windows() : undefined
  );
  const lock = new ControlLock((holder) => {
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
        show: (step) => overlay.show(step),
        thumbnail
      })
    : [];

  return { tools, lock, access };
}
