import type { BrowserWindow as ElectronBrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron';
import type { Channel } from '@mempengy/shared/ipc';
import { getEventHub, push } from '../push';
import type { Sink } from '../sessions';
import { asCall, type Call } from './call';
import { captureHandlers } from './capture';
import { refuseOtherChats } from './chat-ownership';
import { computeHandlers } from './compute';
import { controlDataHandlers } from './control';
import { dataDesktopHandlers } from './data';
import { tryElectron } from './electron-ui';
import { extensionsDesktopHandlers } from './extensions';
import { commentFirstHalves, filesDesktopHandlers } from './files';
import { changeOf, DOC_SAVES, withWindowNotices } from './notices';
import { settingsDesktopHandlers } from './settings';
import { shellHandlers } from './shell';
import { joinHalves } from './split';
import { threadDesktopHandlers, threadFirstHalves } from './threads';
import type { Deps, Handlers } from './types';
import { secondHalves, workingHandlers } from './working';
import { forwardWorkspaceChannels } from './workspace-forwarding';

export type IpcDeps = Omit<Deps, 'rootIfAny' | 'sinkFor' | 'isBusy'>;

/** Both sides of every channel in one process: the two halves of a split call run one after the other. */
function domainHandlers(deps: Deps): Handlers {
  const first = { ...commentFirstHalves(deps), ...threadFirstHalves(deps) };
  const second = secondHalves(deps);
  const joined = Object.fromEntries(
    (Object.keys(first) as (keyof typeof first)[]).map((channel) => [channel, joinHalves(first[channel] as never, second[channel] as never)])
  );
  const handlers = {
    ...controlDataHandlers(deps),
    ...workingHandlers(deps),
    ...joined,
    ...computeHandlers(deps),
    ...shellHandlers(deps),
    ...captureHandlers(deps),
    ...dataDesktopHandlers(deps),
    ...settingsDesktopHandlers(deps),
    ...extensionsDesktopHandlers(deps),
    ...filesDesktopHandlers(deps),
    ...threadDesktopHandlers(deps)
  } as unknown as Handlers;

  return refuseOtherChats(handlers, deps.threads);
}

const depsOf = (base: IpcDeps, sinkFor: Deps['sinkFor']): Deps => ({
  ...base,
  rootIfAny: (threadId) => base.files.root(threadId),
  isBusy: (threadId) => base.runs.isBusy(threadId),
  sinkFor
});

/**
 * Builds the complete channel handler map without binding Electron's `ipcMain` (shared by Electron and `mempengy-server`).
 * The sinks are the app's, not the user's: a window that stays connected is one sink however often its user's handlers are built.
 */
export function createHandlers(base: IpcDeps, sinkFor = nodeSinkRegistry()): Record<string, Call> {
  const deps = depsOf(base, sinkFor);
  const handlers = domainHandlers(deps);

  const out: Record<string, Call> = {};
  for (const channel of Object.keys(handlers) as Channel[]) {
    out[channel] = withWindowNotices(channel, asCall(handlers[channel] as (event: unknown, ...args: unknown[]) => unknown));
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
  const handlers = domainHandlers(depsOf(base, sinkFor));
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
