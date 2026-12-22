import * as dev from './dev'
import { registerFrameScheme } from './shown-protocol'
import { app, ipcMain } from 'electron'
import { join } from 'node:path'
import { createWindow, mainWindow } from './window'

// Keep the data folder from before the rename ("pengy") so existing chats and keys stay put.
// PENGY_USER_DATA points a test run at a scratch folder, so it never touches real chats.
const userData = process.env['PENGY_USER_DATA'] || join(app.getPath('appData'), 'pengy')
app.setName('Mempengy Work')
app.setPath('userData', userData)

registerFrameScheme()

/**
 * This file stays small so the window can open before the rest of the main process is loaded: the agent, providers, stores
 * and tools live in `./bootstrap`, which is imported once the window is loading. The window's preload holds every request
 * back until `app:ready` answers, so the renderer can start parsing at once and still never meets a missing handler.
 */
let booted: () => void
const ready = new Promise<void>((resolve) => (booted = resolve))
ipcMain.handle('app:ready', () => ready)

app.whenReady().then(async () => {
  if (process.platform === 'darwin') app.dock?.setIcon(join(import.meta.dirname, '../../resources/icon.png'))
  if (await dev.runStandalone()) return
  dev.isolateUserData()
  createWindow()
  app.on('activate', () => {
    if (!mainWindow()) createWindow()
  })
  try {
    await (await import('./bootstrap')).boot()
  } catch (e) {
    console.error('[startup] The app failed to start:', e)
  } finally {
    booted()
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
