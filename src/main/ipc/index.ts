import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { Channel } from '../../shared/ipc'
import { push } from '../push'
import type { Sink } from '../sessions'
import { browserHandlers } from './browser'
import { chatHandlers } from './chat'
import { dataHandlers } from './data'
import { extensionsHandlers } from './extensions'
import { filesHandlers } from './files'
import type { HuddleHandlers } from '../huddle/ipc'
import { settingsHandlers } from './settings'
import { threadsHandlers } from './threads'
import type { Deps, Handlers } from './types'

export type IpcDeps = Omit<Deps, 'rootIfAny' | 'sinkFor'>

/** Registers every channel in the contract. The combined type makes a missing handler a compile error. */
export function registerIpc(base: IpcDeps, huddle: HuddleHandlers) {
  const deps: Deps = {
    ...base,
    rootIfAny: (threadId) => {
      if (!threadId) return base.settings.workspace
      try {
        return base.projects.rootOf(threadId)
      } catch {
        return null
      }
    },
    sinkFor: sinkRegistry()
  }

  const handlers: Handlers = {
    ...chatHandlers(deps),
    ...settingsHandlers(deps),
    ...dataHandlers(deps),
    ...extensionsHandlers(deps),
    ...filesHandlers(deps),
    ...huddle,
    ...threadsHandlers(deps),
    ...browserHandlers(deps)
  }

  for (const ch of Object.keys(handlers) as Channel[]) {
    ipcMain.handle(ch, (e, ...args) => (handlers[ch] as (e: IpcMainInvokeEvent, ...a: unknown[]) => unknown)(e, ...args))
  }
}

/** A window is one sink for as long as it lives. A reload keeps the window, and the page attaches again on load. */
function sinkRegistry() {
  const sinks = new WeakMap<WebContents, Sink>()
  return (wc: WebContents): Sink => {
    let sink = sinks.get(wc)
    if (!sink) {
      sink = { send: (d) => push(wc, 'chat:delta', d), alive: () => !wc.isDestroyed() }
      sinks.set(wc, sink)
    }
    return sink
  }
}
