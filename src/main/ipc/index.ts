import type { BrowserWindow as ElectronBrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron';
import type { Channel } from '../../shared/ipc';
import { getEventHub, push } from '../push';
import type { Sink } from '../sessions';
import { captureHandlers } from './capture';
import { chatHandlers } from './chat';
import { dataHandlers } from './data';
import { tryElectron } from './electron-ui';
import { extensionsHandlers } from './extensions';
import { filesHandlers } from './files';
import { settingsHandlers } from './settings';
import { shellHandlers } from './shell';
import { threadsHandlers } from './threads';
import type { Deps, Handlers } from './types';

export type IpcDeps = Omit<Deps, 'rootIfAny' | 'sinkFor'>;

/** Builds the complete channel handler map without binding Electron's `ipcMain` (shared by Electron and `mempengy-server`). */
export function createHandlers(base: IpcDeps): Record<string, (senderId: string, ...args: unknown[]) => unknown> {
  const deps: Deps = {
    ...base,
    rootIfAny: (threadId) => base.files.root(threadId),
    sinkFor: nodeSinkRegistry()
  };

  const handlers = {
    ...chatHandlers(deps),
    ...settingsHandlers(deps),
    ...shellHandlers(deps),
    ...dataHandlers(deps),
    ...extensionsHandlers(deps),
    ...filesHandlers(deps),
    ...threadsHandlers(deps),
    ...captureHandlers(deps)
  } as Handlers;

  const out: Record<string, (senderId: string, ...args: unknown[]) => unknown> = {};
  for (const ch of Object.keys(handlers) as Channel[]) {
    const handle = handlers[ch] as (e: unknown, ...rest: unknown[]) => unknown;
    const change = changeOf(ch);
    if (DOC_SAVES.has(ch)) {
      out[ch] = async (senderId, ...args) => {
        const result = await handle({ sender: senderId }, ...args);
        if (typeof args[0] === 'string' && typeof args[1] === 'number') {
          getEventHub()?.broadcastExcept(senderId, 'artifact:saved', { threadId: args[0], docId: args[1] });
        }

        return result;
      };
    } else if (change) {
      out[ch] = async (senderId, ...args) => {
        const result = await handle({ sender: senderId }, ...args);
        getEventHub()?.broadcastExcept(senderId, change, null);

        return result;
      };
    } else {
      out[ch] = (senderId, ...args) => handle({ sender: senderId }, ...args);
    }
  }

  return out;
}

/** Registers every channel in the contract on Electron's `ipcMain`. */
export function registerIpc(base: IpcDeps) {
  const electron = tryElectron();
  if (!electron) {
    throw new Error('registerIpc requires Electron. Use createHandlers in Node.js.');
  }

  const { BrowserWindow, ipcMain } = electron;
  const deps: Deps = {
    ...base,
    rootIfAny: (threadId) => base.files.root(threadId),
    sinkFor: electronSinkRegistry()
  };

  const handlers = {
    ...chatHandlers(deps),
    ...settingsHandlers(deps),
    ...shellHandlers(deps),
    ...dataHandlers(deps),
    ...extensionsHandlers(deps),
    ...filesHandlers(deps),
    ...threadsHandlers(deps),
    ...captureHandlers(deps)
  } as Handlers;

  for (const ch of Object.keys(handlers) as Channel[]) {
    const handle = handlers[ch] as (e: IpcMainInvokeEvent, ...rest: unknown[]) => unknown;
    const change = changeOf(ch);
    if (DOC_SAVES.has(ch)) {
      ipcMain.handle(ch, async (e, ...args) => tellDocSaved(BrowserWindow, e.sender, args[0], args[1], await handle(e, ...args)));
    } else {
      ipcMain.handle(ch, change ? async (e, ...args) => tellOtherWindows(BrowserWindow, e.sender, change, await handle(e, ...args)) : handle);
    }
  }
}

/** The calls that change what the sidebar lists. The window that made one lists again itself; the others are told. */
const LIBRARY_CHANGES = new Set<Channel>([
  'threads:create',
  'threads:rename',
  'threads:delete',
  'threads:move',
  'threads:moveWorkspace',
  'threads:setPlan',
  'threads:setMode',
  'threads:setPermission',
  'threads:setSandbox',
  'threads:fork',
  'threads:createSideChat',
  'threads:rewind',
  'workspaces:create',
  'workspaces:rename',
  'workspaces:delete',
  'projects:create',
  'projects:update',
  'projects:delete'
]);

/**
 * The calls that change the settings every window shows. Opening a project is left out: each window has its own open, and sets it
 * again when it is focused.
 */
const SETTINGS_CHANGES = new Set<Channel>([
  'settings:setKey',
  'settings:clearKey',
  'settings:connectOllama',
  'settings:update',
  'settings:finishOnboarding',
  'settings:setContextLimit',
  'settings:setVariant',
  'settings:selectModelVariant',
  'profile:set',
  'instructions:setGlobal',
  'providers:addCustom',
  'providers:removeCustom'
]);

/** The user's own saves of a document. Another window showing it reloads it, or says it changed when it has unsaved edits. */
const DOC_SAVES = new Set<Channel>(['artifacts:save', 'artifacts:saveBlocks', 'artifacts:saveBytes']);

function tellDocSaved<Result>(
  BrowserWindow: typeof ElectronBrowserWindow,
  sender: WebContents,
  threadId: unknown,
  docId: unknown,
  result: Result
): Result {
  if (typeof threadId === 'string' && typeof docId === 'number') {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.webContents !== sender) {
        push(win.webContents, 'artifact:saved', { threadId, docId });
      }
    }
  }

  return result;
}

/** What the other windows are told after a call, if anything. */
function changeOf(ch: Channel) {
  if (LIBRARY_CHANGES.has(ch)) {
    return 'library:changed';
  }

  return SETTINGS_CHANGES.has(ch) ? 'settings:changed' : null;
}

function tellOtherWindows<Result>(
  BrowserWindow: typeof ElectronBrowserWindow,
  sender: WebContents,
  change: 'library:changed' | 'settings:changed',
  result: Result
): Result {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.webContents !== sender) {
      push(win.webContents, change, null);
    }
  }

  return result;
}

/** A window is one sink for as long as it lives. A reload keeps the window, and the page attaches again on load. */
function electronSinkRegistry() {
  const sinks = new WeakMap<WebContents, Sink>();

  return (wc: WebContents): Sink => {
    let sink = sinks.get(wc);
    if (!sink) {
      sink = { send: (delta) => push(wc, 'chat:delta', delta), alive: () => !wc.isDestroyed() };
      sinks.set(wc, sink);
    }

    return sink;
  };
}

/** WebSocket client sink keyed by client ID string, cleaned up on socket disconnect. */
function nodeSinkRegistry() {
  const sinks = new Map<string, Sink>();
  getEventHub()?.onDisconnect((id) => {
    sinks.delete(id);
  });

  return (clientId: unknown): Sink => {
    const id = String(clientId ?? 'http');
    let sink = sinks.get(id);
    if (!sink) {
      sink = { send: (delta) => push(id, 'chat:delta', delta), alive: () => getEventHub()?.has(id) ?? false };
      sinks.set(id, sink);
    }

    return sink;
  };
}
