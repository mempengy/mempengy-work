import type { BrowserWindow as ElectronBrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron';
import type { Channel } from '@mempengy/shared/ipc';
import { coreRouting } from '@mempengy/shared/ipc/routing';
import { getEventHub, push } from '../push';
import type { Sink } from '../sessions';
import { captureHandlers } from './capture';
import { chatHandlers } from './chat';
import { dataHandlers } from './data';
import { tryElectron } from './electron-ui';
import { extensionsHandlers } from './extensions';
import { filesHandlers } from './files';
import { computeHandlers } from './compute';
import { gitCredentialHandlers } from './git-credentials';
import { settingsHandlers } from './settings';
import { shellHandlers } from './shell';
import { refuseOtherChats } from './chat-ownership';
import { forwardWorkspaceChannels } from './workspace-forwarding';
import { threadsHandlers } from './threads';
import type { Deps, Handlers } from './types';

export type IpcDeps = Omit<Deps, 'rootIfAny' | 'sinkFor'>;

function domainHandlers(deps: Deps): Handlers {
  const handlers = {
    ...chatHandlers(deps),
    ...settingsHandlers(deps),
    ...computeHandlers(deps),
    ...gitCredentialHandlers(deps),
    ...shellHandlers(deps),
    ...dataHandlers(deps),
    ...extensionsHandlers(deps),
    ...filesHandlers(deps),
    ...threadsHandlers(deps),
    ...captureHandlers(deps)
  } as Handlers;

  return refuseOtherChats(handlers, deps.threads);
}

/**
 * Builds the complete channel handler map without binding Electron's `ipcMain` (shared by Electron and `mempengy-server`).
 * The sinks are the app's, not the user's: a window that stays connected is one sink however often its user's handlers are built.
 */
export function createHandlers(base: IpcDeps, sinkFor = nodeSinkRegistry()): Record<string, (senderId: string, ...args: unknown[]) => unknown> {
  const deps: Deps = {
    ...base,
    rootIfAny: (threadId) => base.files.root(threadId),
    sinkFor
  };

  const handlers = domainHandlers(deps);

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

  forwardWorkspaceChannels(deps, out);

  return out;
}

export type WindowHandler = (e: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

/** Every channel in the contract as `ipcMain` calls it. The app registers them once, and each call goes to its user's. */
export function createWindowHandlers(base: IpcDeps, sinkFor: Deps['sinkFor'] = electronSinkRegistry()): Record<string, WindowHandler> {
  const electron = tryElectron();
  if (!electron) {
    throw new Error('createWindowHandlers requires Electron. Use createHandlers in Node.js.');
  }

  const { BrowserWindow } = electron;
  const deps: Deps = {
    ...base,
    rootIfAny: (threadId) => base.files.root(threadId),
    sinkFor
  };

  const handlers = domainHandlers(deps);
  const out: Record<string, WindowHandler> = {};
  for (const ch of Object.keys(handlers) as Channel[]) {
    const handle = handlers[ch] as WindowHandler;
    const change = changeOf(ch);
    if (DOC_SAVES.has(ch)) {
      out[ch] = async (e, ...args) => tellDocSaved(BrowserWindow, e.sender, args[0], args[1], await handle(e, ...args));
    } else {
      out[ch] = change ? async (e, ...args) => tellOtherWindows(BrowserWindow, e.sender, change, await handle(e, ...args)) : handle;
    }
  }

  return out;
}

/** The user's own saves of a document. Another window showing it reloads it, or says it changed when it has unsaved edits. */
const DOC_SAVES = new Set<Channel>(['artifacts:save', 'artifacts:saveBlocks', 'artifacts:saveBytes']);

function tellDocSaved<Result>(BrowserWindow: typeof ElectronBrowserWindow, sender: WebContents, threadId: unknown, docId: unknown, result: Result): Result {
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
  const { changes } = coreRouting[ch];
  if (changes === 'library') {
    return 'library:changed';
  }

  return changes === 'settings' ? 'settings:changed' : null;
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
export function electronSinkRegistry() {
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
export function nodeSinkRegistry() {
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
