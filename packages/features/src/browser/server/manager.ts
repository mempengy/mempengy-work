import { randomUUID } from 'node:crypto';
import { session, type BrowserWindow, type Rectangle } from 'electron';
import type { BrowserEvent, BrowserTabInfo } from '@mempengy/shared/features/browser/common/types';
import type { BrowserToolManager } from './contract';
import { BrowserService, type BrowserOptions } from './service';
import type { TabGate } from './gate';
import { NO_ACCESS, type BrowserAccess } from './access';
import { isLocalHost, loopbackPort, parseWebAddress } from './address';
import { BrowserFiles } from './files';
import { FILE_SCHEME } from '@mempengy/feature-api/main';
import { guardSession, isNavigationAllowed } from './guard';

import { copy as browserCopy } from '@mempengy/shared/features/browser/copy';
import { placeOf } from '@mempengy/shared/feature-api/shared';
import { WorkingTabs } from './working';

export const MAX_TABS_PER_TASK = 8;

interface Entry {
  svc: BrowserService;
  threadId: string;
}

export interface WorkingTab {
  id: string;
  svc: BrowserService;
  isLast: () => boolean;
}

/**
 * Owns every browser tab. A tab belongs to one chat, so an agent can only see and drive its own chat's tabs.
 * Each tab is its own native view, in the window that shows it. The page reports where each of its panes has room for one.
 */
export class BrowserManager implements BrowserToolManager {
  private tabs = new Map<string, Entry>();
  private current = new Map<string, string>(); // chat -> the tab the agent or user used last
  private busyN = new Map<string, number>(); // tab -> agent calls in flight
  private controlled = new Set<string>(); // tabs the user has taken over
  private turns = new Map<string, Promise<unknown>>(); // tab -> the last agent call queued on it

  private working = new WorkingTabs((id, isWorking) => this.emit({ type: isWorking ? 'working' : 'idle', ...this.describeTab(id) }));

  private readonly access: BrowserAccess;
  private readonly files: BrowserFiles;

  constructor(
    private win: BrowserWindow,
    private emit: (e: BrowserEvent) => void,
    private opts: BrowserOptions & {
      access?: BrowserAccess;
      /** Resolves a container's `localhost:<port>` to a local loopback tunnel port for bridged cloud chats. */
      resolveRemoteLocalhost?: (threadId: string, port: number) => Promise<number | null>;
    } = {}
  ) {
    this.access = opts.access ?? NO_ACCESS;
    this.files = new BrowserFiles(this.access);
    if (!opts.allowLocal) {
      this.guard();
    }
  }

  private guard() {
    const browsing = session.fromPartition(this.opts.partition ?? 'persist:pengy-browser');
    const tabOf = (webContentsId: number) => [...this.tabs.values()].find((tab) => tab.svc.wc.id === webContentsId);
    guardSession(browsing, {
      access: this.access,
      chatOf: (webContentsId) => tabOf(webContentsId)?.threadId,
      onBlocked: (webContentsId, url) => tabOf(webContentsId)?.svc.gate.noteBlocked(url)
    });
    if (browsing.protocol.isProtocolHandled(FILE_SCHEME)) {
      browsing.protocol.unhandle(FILE_SCHEME);
    }

    browsing.protocol.handle(FILE_SCHEME, (request) => this.files.respond(request.url));
  }

  /** What one chat's tab may open. */
  private gateFor(threadId: string): TabGate {
    const isRemoteThread = placeOf(threadId) !== null;

    return {
      resolve: async (raw) => {
        if (!isRemoteThread) {
          const file = await this.files.addressOf(threadId, raw);
          if (file) {
            return file;
          }
        }

        const url = parseWebAddress(raw);
        const port = loopbackPort(url);
        if (!isLocalHost(url.hostname)) {
          return url;
        }

        if (isRemoteThread && port !== null && this.opts.resolveRemoteLocalhost) {
          const localPort = await this.opts.resolveRemoteLocalhost(threadId, port);
          if (localPort !== null) {
            const tunneled = new URL(url.toString());
            tunneled.hostname = '127.0.0.1';
            tunneled.port = String(localPort);

            return tunneled;
          }
        }

        const ports = await this.access.listeningPorts(threadId);
        if (port === null || !ports.has(port)) {
          throw new Error(browserCopy.system.blockedAddress(url.host));
        }

        return url;
      },
      isNavigationAllowed: (from, to) => isNavigationAllowed(from, to, threadId, this.access),
      display: (url) => this.files.displayAddress(url)
    };
  }

  private describeTab(id: string): BrowserTabInfo {
    const tab = this.tabs.get(id)!;

    return { id, threadId: tab.threadId, ...tab.svc.state(), busy: (this.busyN.get(id) ?? 0) > 0, controlled: this.controlled.has(id) };
  }

  has(id: string) {
    return this.tabs.has(id);
  }

  list(threadId: string): BrowserTabInfo[] {
    return [...this.tabs.entries()].filter(([, tab]) => tab.threadId === threadId).map(([id]) => this.describeTab(id));
  }

  /** Create a tab, or return the existing one with that id. A url is only loaded when the tab is created. */
  open(threadId: string, id: string = `b_${randomUUID().slice(0, 6)}`, url?: string, byAgent = false): BrowserTabInfo {
    if (this.tabs.has(id)) {
      if (this.tabs.get(id)!.threadId !== threadId) {
        throw new Error('That tab belongs to another chat.');
      }

      return this.describeTab(id);
    }

    if (this.list(threadId).length >= MAX_TABS_PER_TASK) {
      throw new Error(`Too many browser tabs (max ${MAX_TABS_PER_TASK}). Close one first.`);
    }

    const svc = new BrowserService(this.win, {
      ...this.opts,
      ...(this.opts.allowLocal ? {} : { gate: this.gateFor(threadId) }),
      onChange: () => this.tabs.has(id) && this.emit({ type: 'state', ...this.describeTab(id) })
    });
    this.tabs.set(id, { svc, threadId });
    this.current.set(threadId, id);
    this.emit({ type: 'opened', byAgent, ...this.describeTab(id) });
    if (url) {
      void svc.navigate(url).catch(() => {});
    }

    return this.describeTab(id);
  }

  close(id: string, byAgent = false) {
    const tab = this.tabs.get(id);
    if (!tab) {
      return;
    }

    this.working.drop(id);
    const tabInfo = this.describeTab(id);
    this.tabs.delete(id);
    this.busyN.delete(id);
    this.turns.delete(id);
    this.controlled.delete(id);
    if (this.current.get(tab.threadId) === id) {
      this.current.delete(tab.threadId);
    }

    tab.svc.destroy();
    if (byAgent) {
      this.emit({ type: 'closed', ...tabInfo });
    }
  }

  closeThread(threadId: string) {
    for (const tab of this.list(threadId)) {
      this.close(tab.id);
    }
  }

  /** Closes all local tabs belonging to a remote cloud place (e.g. when removed or local browser is turned off). */
  closePlace(placeId: string) {
    for (const [id, tab] of [...this.tabs.entries()]) {
      if (placeOf(tab.threadId) === placeId) {
        this.close(id, true);
      }
    }
  }

  /** The agent asks the UI to bring a tab to the front (show) or send it back to the background (hide). */
  reveal(id: string, show: boolean) {
    if (this.tabs.has(id)) {
      this.emit({ type: show ? 'show' : 'hide', ...this.describeTab(id) });
    }
  }

  /** The user takes a tab over (the agent is refused on it) or hands it back. */
  control(id: string, on: boolean) {
    if (!this.tabs.has(id)) {
      return;
    }

    if (on) {
      void this.tabs.get(id)!.svc.cursor.remove();
      this.controlled.add(id);
    } else {
      this.controlled.delete(id);
    }

    this.emit({ type: 'state', ...this.describeTab(id) });
  }

  isControlled(id: string) {
    return this.controlled.has(id);
  }

  /** The page of a tab an agent is working in, for the live card to stream. */
  workingFrame(id: string) {
    return this.working.has(id) ? this.tabs.get(id)?.svc.wc.mainFrame : undefined;
  }

  /** The tabs agents are working in, for a window that has just loaded. */
  workingTabs(): BrowserTabInfo[] {
    return this.working.list().map((id) => this.describeTab(id));
  }

  /** A chat's turn is over: its cursors and live card go. */
  endTurn(threadId: string) {
    this.working.end(threadId);
    for (const tab of this.tabs.values()) {
      if (tab.threadId === threadId) {
        void tab.svc.cursor.remove();
      }
    }
  }

  /**
   * Run an agent action on a tab, marking it busy meanwhile. Calls on one tab run one at a time, in the order they were made, and
   * `isLast` says whether another is waiting. Refused while the user has the tab.
   */
  async work<Result>(threadId: string, id: string | undefined, action: (tab: WorkingTab) => Promise<Result>): Promise<Result> {
    const tab = this.use(threadId, id);
    this.busyN.set(tab.id, (this.busyN.get(tab.id) ?? 0) + 1);
    const run = async () => {
      if (this.controlled.has(tab.id)) {
        throw new Error(`The user has taken over tab ${tab.id}. Do not use it; use another tab or ask the user to hand it back.`);
      }

      if (!this.tabs.has(tab.id)) {
        throw new Error(`Tab ${tab.id} was closed.`);
      }

      this.emit({ type: 'state', ...this.describeTab(tab.id) });
      this.working.use(threadId, tab.id);

      return tab.svc.onStage(() => action({ ...tab, isLast: () => (this.busyN.get(tab.id) ?? 1) <= 1 }));
    };

    const turn = (this.turns.get(tab.id) ?? Promise.resolve()).then(run);
    this.turns.set(
      tab.id,
      turn.catch(() => {})
    );
    try {
      return await turn;
    } finally {
      this.busyN.set(tab.id, Math.max(0, (this.busyN.get(tab.id) ?? 1) - 1));
      if (this.tabs.has(tab.id)) {
        this.emit({ type: 'state', ...this.describeTab(tab.id) });
      }
    }
  }

  /** The tab a tool call refers to: the one named, else the last one used, else a new one. */
  use(threadId: string, id?: string): { id: string; svc: BrowserService } {
    if (id) {
      const tab = this.tabs.get(id);
      if (!tab || tab.threadId !== threadId) {
        throw new Error(`There is no browser tab "${id}" in this chat. Call browser_list_tabs.`);
      }

      this.current.set(threadId, id);

      return { id, svc: tab.svc };
    }

    const cur = this.current.get(threadId);
    if (cur && this.tabs.has(cur)) {
      return { id: cur, svc: this.tabs.get(cur)!.svc };
    }

    const first = this.list(threadId)[0];
    const made = first ?? this.open(threadId, undefined, undefined, true);
    this.current.set(threadId, made.id);

    return { id: made.id, svc: this.tabs.get(made.id)!.svc };
  }

  /**
   * Shows a tab in a pane of this window, or hides it. Other tabs are left as they are: each split pane has its own, and hides it
   * itself. A tab that has gone on to another window is not hidden by the one it left.
   */
  setBounds(id: string, rect: Rectangle | null, win = this.win) {
    const tab = this.tabs.get(id);
    if (!tab) {
      return;
    }

    if (!rect) {
      if (tab.svc.isIn(win)) {
        tab.svc.setBounds(null);
      }

      return;
    }

    tab.svc.moveTo(win);
    tab.svc.setBounds(rect);
    this.current.set(tab.threadId, id);
  }

  /** The window's page was loaded anew, so nothing is left in it to hide the tabs it was showing. */
  hideIn(win: BrowserWindow) {
    for (const { svc } of this.tabs.values()) {
      if (svc.isIn(win)) {
        svc.setBounds(null);
      }
    }
  }

  /** A window is closing: its tabs go on, out of sight, in another. */
  leaveWindow(closing: BrowserWindow, next: BrowserWindow) {
    if (this.win === closing) {
      this.win = next;
    }

    for (const { svc } of this.tabs.values()) {
      if (svc.isIn(closing)) {
        svc.setBounds(null);
        svc.moveTo(next);
      }
    }
  }

  /** Whether a tab is in use: in a pane, held by the user, or worked in by the agent. */
  isBusy(): boolean {
    return [...this.tabs].some(([id, { svc }]) => svc.isShown || this.controlled.has(id) || this.working.has(id) || (this.busyN.get(id) ?? 0) > 0);
  }

  service(id: string) {
    return this.tabs.get(id)?.svc;
  }

  /** The chat a tab belongs to. */
  threadOfTab(id: string): string | undefined {
    return this.tabs.get(id)?.threadId;
  }

  destroy() {
    for (const id of [...this.tabs.keys()]) {
      this.close(id);
    }
  }
}
