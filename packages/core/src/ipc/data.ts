import type { DataTransfer } from '../transfer/service';
import type { Deps, Handlers } from './types';
import { copy } from '@mempengy/themes/active';
import { requireDesktop, tryElectron } from './electron-ui';

/** Long enough to read that the import finished. */
const RESTART_AFTER_MS = 1800;

const today = () => new Date().toISOString().slice(0, 10);

const restart = () => {
  const electron = tryElectron();
  if (electron) {
    electron.app.relaunch();
    electron.app.quit();
  }
};

/** The `data` channels that only read: sizes and how an export or import stands. */
export const dataDataHandlers = ({ transfer }: { transfer: Pick<DataTransfer, 'usage' | 'status'> }) =>
  ({
    'data:usage': () => transfer.usage(),
    'data:status': () => transfer.status()
  }) satisfies Partial<Handlers>;

/** Export, import and clear, which go through this computer's dialogs or end the app. */
export const dataDesktopHandlers = ({ transfer }: Pick<Deps, 'transfer'>) => {
  const owner = (e: Electron.IpcMainInvokeEvent) => tryElectron()?.BrowserWindow.fromWebContents(e.sender);

  return {
    'data:cancel': () => transfer.cancel(),
    'data:export': async (e) => {
      if (transfer.busy) {
        return transfer.status();
      }

      const { dialog } = requireDesktop('Export dialog');
      const opts = {
        title: copy.system.data.exportTitle,
        defaultPath: `pengy-export-${today()}.zip`,
        filters: [{ name: copy.system.data.zipFilter, extensions: ['zip'] }]
      };
      const win = owner(e);
      const choice = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);

      return choice.canceled || !choice.filePath ? null : transfer.export(choice.filePath);
    },
    'data:importPick': async (e) => {
      transfer.assertIdle();
      const { dialog } = requireDesktop('Import dialog');
      const opts = {
        title: copy.system.data.importTitle,
        properties: ['openFile' as const],
        filters: [{ name: copy.system.data.exportFilter, extensions: ['zip'] }]
      };
      const win = owner(e);
      const choice = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);

      return choice.canceled || !choice.filePaths[0] ? null : transfer.preview(choice.filePaths[0]);
    },
    'data:import': async () => {
      const result = await transfer.import();
      if (result.op === 'import' && result.stage === 'done') {
        setTimeout(restart, RESTART_AFTER_MS);
      }

      return result;
    },
    'data:clear': () => {
      transfer.scheduleClear();
      restart();
    },
    'data:reset': () => {
      transfer.scheduleReset();
      restart();
    }
  } satisfies Partial<Handlers>;
};
