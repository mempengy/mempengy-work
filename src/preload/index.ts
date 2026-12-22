import { contextBridge, ipcRenderer } from 'electron'
import type { OfficeLiveRequest } from '../shared/office'
import type { ChatDelta } from '../shared/session'
import { CONTRIB_EVENT, type ContribChannel, type ContribEvent } from '../shared/contrib'
import type { BrowserEvent, Channel, IpcInvoke, JobEvent, ProviderAuthState, ProviderUsage, DataProgress } from '../shared/ipc'

type Result<K extends Channel> = Promise<Awaited<ReturnType<IpcInvoke[K]>>>

// Main answers once its handlers exist; until then every request waits, so the page can load while main is still starting.
const ready = ipcRenderer.invoke('app:ready')

const api = {
  platform: process.platform,
  /** Typed request/response call: invoke('settings:get') etc. */
  invoke: <K extends Channel>(channel: K, ...args: Parameters<IpcInvoke[K]>): Result<K> => ready.then(() => ipcRenderer.invoke(channel, ...args)),
  /** A `contrib/` feature's channel. Its types come from the feature's contract (see `contribClient`). */
  invokeContrib: (channel: ContribChannel, ...args: unknown[]): Promise<unknown> =>
    ready.then(() => (channel.startsWith('contrib:') ? ipcRenderer.invoke(channel, ...args) : Promise.reject(new Error(`Not a contrib channel: ${channel}`)))),
  /** Every `contrib/` feature's pushed events. */
  onContribEvent: (cb: (e: ContribEvent) => void) => {
    const h = (_: unknown, e: ContribEvent) => cb(e)
    ipcRenderer.on(CONTRIB_EVENT, h)
    return () => ipcRenderer.removeListener(CONTRIB_EVENT, h)
  },
  /** Changes to any chat, in order. Call `chat:attach` once listening. Returns an unsubscribe function. */
  onChatDelta: (cb: (d: ChatDelta) => void) => {
    const h = (_: unknown, d: ChatDelta) => cb(d)
    ipcRenderer.on('chat:delta', h)
    return () => ipcRenderer.removeListener('chat:delta', h)
  },
  /** Browser tab changes pushed from main (including tabs the agent opens or closes). */
  onBrowserEvent: (cb: (e: BrowserEvent) => void) => {
    const h = (_: unknown, e: BrowserEvent) => cb(e)
    ipcRenderer.on('browser:event', h)
    return () => ipcRenderer.removeListener('browser:event', h)
  },
  /** Requests from the agent's tools to the open Office editor; answer with `office:liveReply`. */
  onOfficeLive: (cb: (r: OfficeLiveRequest) => void) => {
    const h = (_: unknown, r: OfficeLiveRequest) => cb(r)
    ipcRenderer.on('office:live', h)
    return () => ipcRenderer.removeListener('office:live', h)
  },
  /** Background job changes pushed from main. */
  onJobEvent: (cb: (e: JobEvent) => void) => {
    const h = (_: unknown, e: JobEvent) => cb(e)
    ipcRenderer.on('jobs:event', h)
    return () => ipcRenderer.removeListener('jobs:event', h)
  },
  /** Progress of an export or import, pushed from main. */
  onDataProgress: (cb: (p: DataProgress) => void) => {
    const h = (_: unknown, p: DataProgress) => cb(p)
    ipcRenderer.on('data:progress', h)
    return () => ipcRenderer.removeListener('data:progress', h)
  },
  /** Provider usage / rate-limit updates pushed from main. */
  onProviderUsage: (cb: (u: ProviderUsage) => void) => {
    const h = (_: unknown, u: ProviderUsage) => cb(u)
    ipcRenderer.on('providers:usage', h)
    return () => ipcRenderer.removeListener('providers:usage', h)
  },
  /** Provider device-code OAuth state updates pushed from main. */
  onProviderAuthState: (cb: (state: ProviderAuthState) => void) => {
    const h = (_: unknown, state: ProviderAuthState) => cb(state)
    ipcRenderer.on('providers:authState', h)
    return () => ipcRenderer.removeListener('providers:authState', h)
  }
}

contextBridge.exposeInMainWorld('pengy', api)
export type PengyApi = typeof api
