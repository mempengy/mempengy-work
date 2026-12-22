import { app, BrowserWindow, dialog } from 'electron'
import type { Deps, Handlers } from './types'
import type { DataProgress } from '../../shared/ipc'
import { exportFileName, threadToMarkdown } from '../../shared/export'
import { dataSizes, scheduleClear } from '../stored-data'
import { ExportCancelled, exportAll, type Progress } from '../transfer/export'
import { applyImport, ImportCancelled, ImportError, previewImport } from '../transfer/import'
import { copy } from '../../themes/active'

const SEND_EVERY_MS = 250

/** The one export or import that may run at a time. Its progress goes to every window, a few times a second. */
function createJob() {
  let current: DataProgress | null = null
  let abort: AbortController | null = null
  let sentAt = 0
  const send = (p: DataProgress) => {
    current = p
    sentAt = Date.now()
    for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send('data:progress', p)
  }
  return {
    status: () => current,
    busy: () => current?.stage === 'running' || current?.stage === 'finishing',
    cancel: () => abort?.abort(),
    async run(op: DataProgress['op'], fn: (signal: AbortSignal, onProgress: (p: Progress) => void) => Promise<Partial<DataProgress>>): Promise<DataProgress> {
      abort = new AbortController()
      const tick = (p: Progress) => {
        const stage = p.finishing ? 'finishing' : 'running'
        if (stage === current?.stage && Date.now() - sentAt < SEND_EVERY_MS) return
        send({ op, stage, phase: p.phase, done: p.done, total: p.total, bytes: p.bytes, totalBytes: p.totalBytes })
      }
      send({ op, stage: 'running', bytes: 0, totalBytes: 0 })
      try {
        const done = await fn(abort.signal, tick)
        send({ op, stage: 'done', bytes: current?.totalBytes ?? 0, totalBytes: current?.totalBytes ?? 0, ...done })
      } catch (e) {
        const cancelled = e instanceof ExportCancelled || e instanceof ImportCancelled
        send({ op, stage: cancelled ? 'cancelled' : 'error', bytes: 0, totalBytes: 0, message: cancelled ? undefined : errorText(e) })
      }
      abort = null
      return current!
    }
  }
}

function errorText(e: unknown): string {
  if (e instanceof ImportError) return e.message
  const code = (e as NodeJS.ErrnoException)?.code
  if (code === 'ENOSPC') return copy.system.data.diskFull
  if (code === 'EACCES' || code === 'EPERM') return copy.system.data.cannotWrite
  return copy.system.data.wrong(e instanceof Error ? e.message : String(e))
}

const today = () => new Date().toISOString().slice(0, 10)

/** The `data` channels: sizes, export, import and clear. */
export const dataHandlers = ({ threads, memory, paths }: Deps) => {
  const job = createJob()
  let picked: string | null = null
  const owner = (e: Electron.IpcMainInvokeEvent) => BrowserWindow.fromWebContents(e.sender)

  function* readable() {
    const used = new Set<string>()
    for (const t of threads.list()) {
      let name = `readable/chats/${exportFileName(t.title).replace(/\.md$/, '')}`
      if (used.has(name)) name += `-${t.id.slice(0, 8)}`
      used.add(name)
      yield { path: `${name}.md`, content: threadToMarkdown(t.title, threads.load(t.id)) }
    }
    for (const a of threads.db.prepare("SELECT id, title, markdown FROM artifacts WHERE kind = 'doc'").all() as { id: number; title: string; markdown: string }[]) {
      yield { path: `readable/documents/${a.id}-${exportFileName(a.title)}`, content: a.markdown }
    }
  }

  return {
    'data:usage': () => ({ ...dataSizes(paths), chats: threads.list().length }),
    'data:status': () => job.status(),
    'data:cancel': () => job.cancel(),
    'data:export': async (e) => {
      if (job.busy()) return job.status()
      const opts = { title: copy.system.data.exportTitle, defaultPath: `pengy-export-${today()}.zip`, filters: [{ name: copy.system.data.zipFilter, extensions: ['zip'] }] }
      const win = owner(e)
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      if (r.canceled || !r.filePath) return null
      const out = r.filePath
      return job.run('export', async (signal, onProgress) => {
        threads.flushAll()
        const res = await exportAll({ db: threads.db, dir: paths.history, workspaceRoot: paths.workspaces, appVersion: app.getVersion(), memory: memory.list(), out, signal, onProgress, readable })
        return { path: res.path, bytes: res.bytes, totalBytes: res.bytes }
      })
    },
    'data:importPick': async (e) => {
      if (job.busy()) throw new Error(copy.system.data.busy)
      const opts = { title: copy.system.data.importTitle, properties: ['openFile' as const], filters: [{ name: copy.system.data.exportFilter, extensions: ['zip'] }] }
      const win = owner(e)
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (r.canceled || !r.filePaths[0]) return null
      picked = null
      const preview = await previewImport(r.filePaths[0], threads.db).catch((err) => {
        throw new Error(errorText(err))
      })
      picked = r.filePaths[0]
      return preview
    },
    'data:import': async () => {
      if (job.busy()) return job.status()!
      if (!picked) throw new Error(copy.system.data.chooseFirst)
      const path = picked
      const res = await job.run('import', async (signal, onProgress) => {
        const r = await applyImport({ path, db: threads.db, dir: paths.history, workspaceRoot: paths.workspaces, memory, signal, onProgress })
        return { message: copy.system.data.imported(r.chats, r.skippedChats) }
      })
      if (res.stage === 'done') setTimeout(() => (app.relaunch(), app.quit()), 1800) // stores and the agent's saved state read the database once at start
      return res
    },
    'data:clear': () => {
      if (job.busy()) throw new Error(copy.system.data.waitExport)
      scheduleClear(paths)
      app.relaunch()
      app.quit()
    }
  } satisfies Partial<Handlers>
}
