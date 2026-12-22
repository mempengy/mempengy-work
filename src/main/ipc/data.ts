import { app, BrowserWindow, dialog } from 'electron';
import type { Deps, Handlers } from './types';
import { copy } from '../../themes/active';

/** Long enough to read that the import finished. */
const RESTART_AFTER_MS = 1800;

const today = () => new Date().toISOString().slice(0, 10);

const restart = () => {
  app.relaunch();
  app.quit();
};

/** The `data` channels: sizes, export, import and clear. */
export const dataHandlers = ({ transfer }: Deps) => {
  const owner = (e: Electron.IpcMainInvokeEvent) => BrowserWindow.fromWebContents(e.sender);

  return {
    'data:usage': () => transfer.usage(),
    'data:status': () => transfer.status(),
    'data:cancel': () => transfer.cancel(),
    'data:export': async (e) => {
      if (transfer.busy) {
        return transfer.status();
      }

      const opts = {
        title: copy.system.data.exportTitle,
        defaultPath: `pengy-export-${today()}.zip`,
        filters: [{ name: copy.system.data.zipFilter, extensions: ['zip'] }]
      };
      const win = owner(e);
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);

      return r.canceled || !r.filePath ? null : transfer.export(r.filePath);
    },
    'data:importPick': async (e) => {
      transfer.assertIdle();
      const opts = {
        title: copy.system.data.importTitle,
        properties: ['openFile' as const],
        filters: [{ name: copy.system.data.exportFilter, extensions: ['zip'] }]
      };
      const win = owner(e);
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);

      return r.canceled || !r.filePaths[0] ? null : transfer.preview(r.filePaths[0]);
    },
    'data:import': async () => {
      const res = await transfer.import();
      if (res.op === 'import' && res.stage === 'done') {
        setTimeout(restart, RESTART_AFTER_MS);
      }

      return res;
    },
    'data:clear': () => {
      transfer.scheduleClear();
      restart();
    }
  } satisfies Partial<Handlers>;
};
