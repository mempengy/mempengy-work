import { contextBridge, ipcRenderer } from 'electron'
import type { ThreadEvent } from '../shared/events'
import type { BrowserEvent, Channel, IpcInvoke, JobEvent } from '../shared/ipc'

type Result<K extends Channel> = Promise<Awaited<ReturnType<IpcInvoke[K]>>>

const api = {
  platform: process.platform,
  /** Typed request/response call: invoke('settings:get') etc. */
  invoke: <K extends Channel>(channel: K, ...args: Parameters<IpcInvoke[K]>): Result<K> => ipcRenderer.invoke(channel, ...args),
  /** Streamed agent events. Returns an unsubscribe function. */
  onAgentEvent: (cb: (e: ThreadEvent) => void) => {
    const h = (_: unknown, e: ThreadEvent) => cb(e)
    ipcRenderer.on('agent:event', h)
    return () => ipcRenderer.removeListener('agent:event', h)
  },
  /** Browser tab changes pushed from main (including tabs the agent opens or closes). */
  onBrowserEvent: (cb: (e: BrowserEvent) => void) => {
    const h = (_: unknown, e: BrowserEvent) => cb(e)
    ipcRenderer.on('browser:event', h)
    return () => ipcRenderer.removeListener('browser:event', h)
  },
  /** Background job changes pushed from main. */
  onJobEvent: (cb: (e: JobEvent) => void) => {
    const h = (_: unknown, e: JobEvent) => cb(e)
    ipcRenderer.on('jobs:event', h)
    return () => ipcRenderer.removeListener('jobs:event', h)
  }
}

contextBridge.exposeInMainWorld('pengy', api)
export type PengyApi = typeof api
