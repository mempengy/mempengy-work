import { BrowserWindow, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import type { Channel } from '../../shared/ipc';
import { push } from '../push';
import type { Sink } from '../sessions';
import { browserHandlers } from './browser';
import { chatHandlers } from './chat';
import { dataHandlers } from './data';
import { extensionsHandlers } from './extensions';
import { filesHandlers } from './files';
import type { HuddleHandlers } from '../huddle/ipc';
import { settingsHandlers } from './settings';
import { shellHandlers } from './shell';
import { threadsHandlers } from './threads';
import type { Deps, Handlers } from './types';

export type IpcDeps = Omit<Deps, 'rootIfAny' | 'sinkFor'>;

/** Registers every channel in the contract. The combined type makes a missing handler a compile error. */
export function registerIpc(base: IpcDeps, huddle: HuddleHandlers) {
  const deps: Deps = {
    ...base,
    rootIfAny: (threadId) => base.files.root(threadId),
    sinkFor: sinkRegistry()
  };

  const handlers: Handlers = {
    ...chatHandlers(deps),
    ...settingsHandlers(deps),
    ...shellHandlers(deps),
    ...dataHandlers(deps),
    ...extensionsHandlers(deps),
    ...filesHandlers(deps),
    ...huddle,
    ...threadsHandlers(deps),
    ...browserHandlers(deps)
  };

  for (const ch of Object.keys(handlers) as Channel[]) {
    const handle = handlers[ch] as (e: IpcMainInvokeEvent, ...rest: unknown[]) => unknown;
    const change = changeOf(ch);
    if (DOC_SAVES.has(ch)) {
      ipcMain.handle(ch, async (e, ...args) => tellDocSaved(e.sender, args[0], args[1], await handle(e, ...args)));
    } else {
      ipcMain.handle(ch, change ? async (e, ...args) => tellOtherWindows(e.sender, change, await handle(e, ...args)) : handle);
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
  'threads:setHuddleMode',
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
  'settings:setSearchKey',
  'settings:clearSearchKey',
  'settings:setSearch',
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

function tellDocSaved<Result>(sender: WebContents, threadId: unknown, docId: unknown, result: Result): Result {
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

function tellOtherWindows<Result>(sender: WebContents, change: 'library:changed' | 'settings:changed', result: Result): Result {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.webContents !== sender) {
      push(win.webContents, change, null);
    }
  }

  return result;
}

/** A window is one sink for as long as it lives. A reload keeps the window, and the page attaches again on load. */
function sinkRegistry() {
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
