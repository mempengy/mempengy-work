import * as dev from './dev'
import { registerFrameScheme } from './shown-protocol'
import { app, ipcMain, type BrowserWindow } from 'electron'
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
 * and tools live in `./bootstrap`, which is imported once the window shows: loading it keeps this process busy for a few hundred
 * milliseconds, and the page can neither load nor appear meanwhile. The window's preload holds every request back until `app:ready` answers, so
 * the renderer can start at once and still never meets a missing handler.
 */
let booted: () => void
const ready = new Promise<void>((resolve) => (booted = resolve))
ipcMain.handle('app:ready', () => ready)

/** The longest the rest of the app waits for the page: a dev server that is down must not keep it from starting. */
const PAGE_WAIT_MS = 2000

/** Settles once the window is on screen with its first paint, or the page failed to load, or it took too long. */
const windowShown = (win: BrowserWindow | undefined) =>
  new Promise<void>((resolve) => {
    if (!win) return resolve()
    const timer = setTimeout(resolve, PAGE_WAIT_MS)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    // Not `dom-ready`: that comes before `ready-to-show`, which would then wait behind the import and keep the window hidden.
    // The window's own listener was added first, so it is showing by now; the extra turn lets that reach the screen.
    win.once('ready-to-show', () => setImmediate(done))
    win.webContents.once('did-fail-load', done)
    win.once('closed', done)
  })

/** Milliseconds since the process started, for the startup line in the log. */
const sinceStart = () => Math.round(Date.now() - (process.getCreationTime() ?? Date.now()))

app.whenReady().then(async () => {
  if (process.platform === 'darwin') app.dock?.setIcon(join(import.meta.dirname, '../../resources/icon.png'))
  if (await dev.runStandalone()) return
  dev.isolateUserData()
  createWindow()
  app.on('activate', () => {
    if (!mainWindow()) createWindow()
  })
  await windowShown(mainWindow())
  const shown = sinceStart()
  try {
    const { boot } = await import('./bootstrap')
    const loaded = sinceStart()
    await boot()
    console.log(`[startup] window ${shown} ms, code loaded ${loaded} ms, ready ${sinceStart()} ms`)
  } catch (e) {
    console.error('[startup] The app failed to start:', e)
  } finally {
    booted()
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
