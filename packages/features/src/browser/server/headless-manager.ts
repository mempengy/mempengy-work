import { randomUUID } from 'node:crypto';
import type { BrowserEvent, BrowserFrameEvent, BrowserInputEvent, BrowserTabInfo } from '@mempengy/shared/features/browser/common/types';
import { copy as browserCopy } from '@mempengy/shared/features/browser/copy';
import { NO_ACCESS, type BrowserAccess } from './access';
import { isLocalHost, loopbackPort, parseWebAddress } from './address';
import { CdpClient } from './cdp-client';
import type { BrowserPage, BrowserToolManager, Shot, WorkingPage } from './contract';
import { isNavigationAllowed, isRequestAllowed } from './guard';
import {
  callOn,
  centreOf,
  checkUncovered,
  chooseOption,
  clickAt,
  fillField,
  nameAt,
  pressKey,
  SUBMIT_LABEL,
  type Modifier,
  type Point,
  type Send
} from './input';
import { PageTree, type AccessibilityNode, type PageRead } from './tree';
import { wait, waitForText } from './wait';
import { WorkingTabs } from './working';

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;
const MAX_SHOT = 1568;
const SETTLE_DELAYS_MS = [150, 200, 300, 500];

interface HeadlessTabState {
  id: string;
  threadId: string;
  targetId: string;
  sessionId: string;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  width: number;
  height: number;
  visible: boolean;
  streaming: boolean;
  lastFrame: string;
}

/** One headless Chromium tab controlled over CDP with live JPEG screencast streaming. */
export class HeadlessBrowserService implements BrowserPage {
  readonly stateObj: HeadlessTabState;
  readonly tree = new PageTree();
  /** Image pixels per CSS pixel of the last clickable viewport screenshot, and the viewport width it was taken at. */
  private shot: { scale: number; width: number } | null = null;
  private readonly send: Send;

  constructor(
    private readonly cdp: CdpClient,
    state: HeadlessTabState,
    private readonly onStateChange: () => void,
    private readonly isAllowedUrl: (from: string, to: string) => boolean | Promise<boolean> = () => true
  ) {
    this.stateObj = state;
    this.send = <Result = unknown>(method: string, params?: object) => this.cdp.send<Result>(method, params ?? {}, this.stateObj.sessionId);
  }

  get currentUrl(): string {
    return this.stateObj.url;
  }

  private async evaluate<Result>(expression: string): Promise<Result> {
    const evaluation = await this.send<{ result?: { value?: Result } }>('Runtime.evaluate', { expression, returnByValue: true });

    return evaluation.result?.value as Result;
  }

  private async read(): Promise<PageRead> {
    const { nodes } = await this.send<{ nodes?: AccessibilityNode[] }>('Accessibility.getFullAXTree');

    return this.tree.read(nodes ?? []);
  }

  private describePage(pageText: string): string {
    return `URL: ${this.stateObj.url}\nTitle: ${this.stateObj.title}\n${pageText}`;
  }

  async setViewport(width: number, height: number): Promise<void> {
    const clampedWidth = Math.max(320, Math.min(1920, Math.round(width)));
    const clampedHeight = Math.max(240, Math.min(1440, Math.round(height)));
    if (this.stateObj.width === clampedWidth && this.stateObj.height === clampedHeight) {
      return;
    }

    this.stateObj.width = clampedWidth;
    this.stateObj.height = clampedHeight;
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: clampedWidth,
      height: clampedHeight,
      deviceScaleFactor: 1,
      mobile: false
    });
  }

  async startScreencast(): Promise<void> {
    if (this.stateObj.streaming) {
      return;
    }

    this.stateObj.streaming = true;
    await this.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 65,
      maxWidth: this.stateObj.width,
      maxHeight: this.stateObj.height,
      everyNthFrame: 1
    });
  }

  async stopScreencast(): Promise<void> {
    if (!this.stateObj.streaming) {
      return;
    }

    this.stateObj.streaming = false;
    await this.send('Page.stopScreencast', {}).catch(() => undefined);
  }

  async navigate(rawUrl: string): Promise<string> {
    const parsed = parseWebAddress(rawUrl);
    if (!parsed) {
      throw new Error(`Invalid URL: ${rawUrl}`);
    }

    const url = parsed.href;
    if (!(await this.isAllowedUrl(this.stateObj.url, url))) {
      throw new Error(`Blocked navigation to ${url}`);
    }

    this.stateObj.loading = true;
    this.stateObj.url = url;
    this.onStateChange();
    await this.send('Page.navigate', { url });
    await wait(400);
    await this.refreshMeta();

    return `Navigated to ${this.stateObj.url}`;
  }

  async refreshMeta(): Promise<void> {
    try {
      const meta = await this.evaluate<{ url: string; title: string } | undefined>('({ url: location.href, title: document.title })');
      if (meta) {
        this.stateObj.url = meta.url;
        this.stateObj.title = meta.title;
      }

      const history = await this.send<{ currentIndex: number; entries: unknown[] }>('Page.getNavigationHistory');
      this.stateObj.canBack = history.currentIndex > 0;
      this.stateObj.canForward = history.currentIndex < history.entries.length - 1;
    } catch {
      // Tab may be navigating or closing.
    }

    this.onStateChange();
  }

  async nav(action: 'back' | 'forward' | 'reload' | 'stop'): Promise<void> {
    if (action === 'reload') {
      await this.send('Page.reload');
    } else if (action === 'stop') {
      await this.send('Page.stopLoading');
    } else {
      const history = await this.send<{ currentIndex: number; entries: { id: number }[] }>('Page.getNavigationHistory');
      const nextIndex = action === 'back' ? history.currentIndex - 1 : history.currentIndex + 1;
      const entry = history.entries[nextIndex];
      if (entry) {
        await this.send('Page.navigateToHistoryEntry', { entryId: entry.id });
      }
    }

    await wait(250);
    await this.refreshMeta();
  }

  async back(): Promise<string> {
    const history = await this.send<{ currentIndex: number; entries: { id: number }[] }>('Page.getNavigationHistory');
    const previous = history.entries[history.currentIndex - 1];
    if (!previous) {
      throw new Error('There is no earlier page in this tab.');
    }

    await this.send('Page.navigateToHistoryEntry', { entryId: previous.id });
    await wait(250);
    await this.refreshMeta();

    return `Went back to ${this.stateObj.url}`;
  }

  async screenshot(): Promise<string> {
    // oxlint-disable-next-line id-denylist -- field name in CDP Page.captureScreenshot response
    const result = await this.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    this.stateObj.lastFrame = `data:image/png;base64,${result.data}`;

    return result.data;
  }

  async still(): Promise<string> {
    if (this.stateObj.lastFrame) {
      return this.stateObj.lastFrame;
    }

    const base64 = await this.screenshot();

    return `data:image/png;base64,${base64}`;
  }

  async look({ ref, fullPage }: { ref?: string; fullPage?: boolean } = {}): Promise<Shot> {
    let element: { x: number; y: number; width: number; height: number } | undefined;
    if (ref) {
      const backendNodeId = this.tree.nodeOf(ref);
      await this.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => undefined);
      const { model } = await this.send<{ model: { border: number[] } }>('DOM.getBoxModel', { backendNodeId });
      const [left, top, right, , , bottom] = model.border;
      element = {
        x: Math.max(0, Math.floor(left)),
        y: Math.max(0, Math.floor(top)),
        width: Math.max(1, Math.ceil(right - left)),
        height: Math.max(1, Math.ceil(bottom - top))
      };
    }

    const [viewportWidth, viewportHeight, fullHeight] = await this.evaluate<[number, number, number]>(
      '[innerWidth, innerHeight, document.documentElement.scrollHeight]'
    );
    const clipWidth = element ? element.width : viewportWidth;
    const clipHeight = element ? element.height : fullPage ? Math.min(fullHeight, viewportWidth * 4) : viewportHeight;
    const scale = Math.min(1, MAX_SHOT / Math.max(1, clipWidth, clipHeight));
    const width = Math.max(1, Math.round(clipWidth * scale));
    const height = Math.max(1, Math.round(clipHeight * scale));

    // oxlint-disable-next-line id-denylist -- field name in CDP Page.captureScreenshot response
    const { data } = await this.send<{ data: string }>('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 80,
      captureBeyondViewport: Boolean(fullPage || element),
      clip: {
        x: element ? element.x : 0,
        y: element ? element.y : 0,
        width: clipWidth,
        height: clipHeight,
        scale
      }
    });

    const isClickable = !element && !fullPage;
    if (isClickable) {
      this.shot = { scale: width / viewportWidth, width: viewportWidth };
    }

    return { base64: data, width, height, isClickable };
  }

  async text(max = 8000): Promise<string> {
    const body = await this.evaluate<string>('document.body?.innerText ?? ""');

    return String(body ?? '').slice(0, max);
  }

  async snapshot(): Promise<string> {
    await this.refreshMeta();
    const { text } = await this.read();

    return this.describePage(text);
  }

  async settle(): Promise<PageRead & { page: string }> {
    let previous: PageRead | undefined;
    for (const delay of SETTLE_DELAYS_MS) {
      await wait(delay);
      await this.refreshMeta();
      const next = await this.read();
      const isSettled = previous?.text === next.text;
      previous = next;
      if (isSettled) {
        break;
      }
    }

    return { ...previous!, page: this.describePage(previous!.text) };
  }

  async click(target: string | Point): Promise<string> {
    if (typeof target !== 'string') {
      return this.clickPoint(target);
    }

    const backendNodeId = this.tree.nodeOf(target);
    const point = await centreOf(this.send, backendNodeId);
    await checkUncovered(this.send, backendNodeId, point);
    await clickAt(this.send, point);

    return `Clicked ${target}`;
  }

  private async clickPoint({ x, y }: Point): Promise<string> {
    const width = await this.evaluate<number>('innerWidth');
    if (!this.shot || this.shot.width !== width) {
      throw new Error('Take a screenshot of the visible page first: x and y are pixels of it.');
    }

    const point = { x: x / this.shot.scale, y: y / this.shot.scale };
    const label = await nameAt(this.send, point);
    await clickAt(this.send, point);

    return `Clicked at ${x}, ${y}${label ? ` (${JSON.stringify(label.slice(0, 80))})` : ''}`;
  }

  async type(ref: string, text: string, submit = false, append = false): Promise<string> {
    const backendNodeId = this.tree.nodeOf(ref);
    await centreOf(this.send, backendNodeId);
    await fillField(this.send, backendNodeId, text, append);
    if (submit) {
      await pressKey(this.send, 'enter');
    }

    return `Typed into ${ref}${submit ? ' and pressed Enter' : ''}`;
  }

  async press(key: string, modifiers: Modifier[] = []): Promise<string> {
    await pressKey(this.send, key, modifiers);

    return `Pressed ${[...modifiers, key].join('+')}`;
  }

  async select(ref: string, option: string): Promise<string> {
    const backendNodeId = this.tree.nodeOf(ref);
    await centreOf(this.send, backendNodeId);
    await chooseOption(this.send, backendNodeId, option);

    return `Chose ${JSON.stringify(option)} in ${ref}`;
  }

  async scroll(direction: 'up' | 'down' | 'left' | 'right', ref?: string): Promise<string> {
    const [width, height] = await this.evaluate<[number, number]>('[innerWidth, innerHeight]');
    const point = ref ? await centreOf(this.send, this.tree.nodeOf(ref)) : { x: width / 2, y: height / 2 };
    const sign = direction === 'up' || direction === 'left' ? -1 : 1;
    const isSideways = direction === 'left' || direction === 'right';
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      ...point,
      deltaX: isSideways ? sign * width * 0.8 : 0,
      deltaY: isSideways ? 0 : sign * height * 0.8
    });

    return `Scrolled ${direction}`;
  }

  waitFor(text: string, seconds: number, signal?: AbortSignal): Promise<boolean> {
    return waitForText(() => this.evaluate<string>('document.body?.innerText ?? ""'), text, { seconds, signal });
  }

  async submitLabel(ref?: string): Promise<string> {
    return ref ? callOn<string>(this.send, this.tree.nodeOf(ref), SUBMIT_LABEL) : this.evaluate<string>(`(${SUBMIT_LABEL}).call(null)`);
  }

  async dispatchInput(input: BrowserInputEvent): Promise<void> {
    if (input.kind === 'mouse') {
      await this.send('Input.dispatchMouseEvent', {
        type: input.type,
        x: input.x,
        y: input.y,
        button: input.button ?? 'left',
        clickCount: input.clickCount ?? 1
      });
    } else if (input.kind === 'wheel') {
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: input.x,
        y: input.y,
        deltaX: input.deltaX,
        deltaY: input.deltaY
      });
    } else if (input.kind === 'key') {
      await this.send('Input.dispatchKeyEvent', {
        type: input.type,
        key: input.key,
        ...(input.text ? { text: input.text } : {})
      });
    }
  }
}

/** Manages headless Chromium tabs over CDP for `mempengy-server` with live screencast frames. */
export class HeadlessBrowserManager implements BrowserToolManager {
  private cdp: CdpClient | null = null;
  private launching: Promise<CdpClient> | null = null;
  private isDestroyed = false;
  /** Tabs being made, which have no entry yet. */
  private opening = 0;
  private readonly tabs = new Map<string, HeadlessBrowserService>();
  private readonly current = new Map<string, string>();
  private readonly busyN = new Map<string, number>();
  private readonly controlled = new Set<string>();
  private readonly working: WorkingTabs;
  private readonly access: BrowserAccess;

  constructor(
    private readonly emitEvent: (event: BrowserEvent) => void,
    private readonly emitFrame: (frame: BrowserFrameEvent) => void,
    options: { access?: BrowserAccess } = {}
  ) {
    this.access = options.access ?? NO_ACCESS;
    this.working = new WorkingTabs((id, isWorking) => {
      if (!this.tabs.has(id)) {
        return;
      }

      this.emitEvent({ type: isWorking ? 'working' : 'idle', ...this.describeTab(id) });
      const service = this.tabs.get(id);
      if (service) {
        this.syncScreencast(service);
      }
    });
  }

  private syncScreencast(service: HeadlessBrowserService): void {
    const shouldStream = service.stateObj.visible || this.working.has(service.stateObj.id);
    if (shouldStream) {
      void service.startScreencast().catch(() => undefined);
    } else {
      void service.stopScreencast();
    }
  }

  private async ensureClient(): Promise<CdpClient> {
    if (this.isDestroyed) {
      throw new Error('The browser has closed.');
    }

    if (this.cdp) {
      return this.cdp;
    }

    this.launching ??= CdpClient.launch()
      .then(async (client) => {
        // Destroyed while Chrome was starting: nothing else will end this one.
        if (this.isDestroyed) {
          await client.close();
          throw new Error('The browser has closed.');
        }

        this.cdp = client;
        client.onEvent((method, params, sessionId) => this.handleCdpEvent(method, params, sessionId));
        client.onClose(() => {
          if (this.cdp === client) {
            this.cdp = null;
            this.launching = null;
            this.tabs.clear();
          }
        });
        await client.send('Target.setDiscoverTargets', { discover: true }).catch(() => undefined);

        return client;
      })
      .catch((error) => {
        this.launching = null;
        throw error;
      });

    return this.launching;
  }

  private handleCdpEvent(method: string, params: Record<string, unknown>, sessionId?: string): void {
    // Redirect target="_blank" popups into the opener tab, matching Electron's setWindowOpenHandler.
    if (method === 'Target.targetCreated') {
      const info = params.targetInfo as { targetId?: string; type?: string; openerId?: string; url?: string } | undefined;
      if (info?.type === 'page' && info.openerId && info.targetId) {
        const opener = [...this.tabs.values()].find((candidate) => candidate.stateObj.targetId === info.openerId);
        if (opener) {
          void this.cdp?.send('Target.closeTarget', { targetId: info.targetId }).catch(() => undefined);
          if (info.url && /^https?:\/\//.test(info.url)) {
            void opener.navigate(info.url).catch(() => undefined);
          }
        }
      }

      return;
    }

    if (!sessionId) {
      return;
    }

    const service = [...this.tabs.values()].find((candidate) => candidate.stateObj.sessionId === sessionId);
    if (!service) {
      return;
    }

    if (method === 'Fetch.requestPaused') {
      const requestId = String(params.requestId ?? '');
      const requestInfo = params.request as { url?: string } | undefined;
      const resourceType = String(params.resourceType ?? '');
      const requestUrl = requestInfo?.url ?? '';
      if (requestId) {
        const pages = service.stateObj.url ? [service.stateObj.url] : [];
        void isRequestAllowed({ url: requestUrl, pages, threadId: service.stateObj.threadId, isTopLevel: resourceType === 'Document' }, this.access)
          .then((allowed) =>
            allowed
              ? this.cdp?.send('Fetch.continueRequest', { requestId }, sessionId)
              : this.cdp?.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, sessionId)
          )
          .catch(() => undefined);
      }

      return;
    }

    if (method === 'Page.screencastFrame') {
      const data = String(params.data ?? '');
      const frameSessionId = Number(params.sessionId ?? 0);
      if (frameSessionId) {
        void this.cdp?.send('Page.screencastFrameAck', { sessionId: frameSessionId }, sessionId).catch(() => undefined);
      }

      if (data) {
        const dataUrl = `data:image/jpeg;base64,${data}`;
        service.stateObj.lastFrame = dataUrl;
        this.emitFrame({
          tabId: service.stateObj.id,
          dataUrl,
          width: service.stateObj.width,
          height: service.stateObj.height
        });
      }
    } else if (method === 'Page.loadEventFired' || method === 'Page.frameNavigated') {
      service.stateObj.loading = false;
      void service.refreshMeta();
    }
  }

  private describeTab(id: string): BrowserTabInfo {
    const service = this.tabs.get(id);
    if (!service) {
      return {
        id,
        threadId: '',
        url: '',
        title: '',
        loading: false,
        canBack: false,
        canForward: false,
        busy: false,
        controlled: false
      };
    }

    const tabState = service.stateObj;

    return {
      id: tabState.id,
      threadId: tabState.threadId,
      url: tabState.url,
      title: tabState.title,
      loading: tabState.loading,
      canBack: tabState.canBack,
      canForward: tabState.canForward,
      busy: (this.busyN.get(id) ?? 0) > 0,
      controlled: this.controlled.has(id)
    };
  }

  async open(threadId: string, tabId: string = randomUUID(), url?: string, byAgent = false): Promise<BrowserTabInfo> {
    const existing = this.tabs.get(tabId);
    if (existing) {
      if (url) {
        await existing.navigate(url);
      }

      return this.describeTab(tabId);
    }

    this.opening++;
    try {
      return await this.createTab(threadId, tabId, url, byAgent);
    } finally {
      this.opening--;
    }
  }

  private async createTab(threadId: string, tabId: string, url: string | undefined, byAgent: boolean): Promise<BrowserTabInfo> {
    const cdp = await this.ensureClient();
    const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('DOM.enable', {}, sessionId);
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT, deviceScaleFactor: 1, mobile: false }, sessionId);

    const state: HeadlessTabState = {
      id: tabId,
      threadId,
      targetId,
      sessionId,
      url: '',
      title: '',
      loading: false,
      canBack: false,
      canForward: false,
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
      visible: false,
      streaming: false,
      lastFrame: ''
    };

    const service = new HeadlessBrowserService(
      cdp,
      state,
      () => this.emitEvent({ type: 'state', ...this.describeTab(tabId) }),
      async (from, to) => {
        const parsed = parseWebAddress(to);
        if (isLocalHost(parsed.hostname)) {
          const port = loopbackPort(parsed);
          const ports = await this.access.listeningPorts(threadId);
          if (port === null || !ports.has(port)) {
            throw new Error(browserCopy.system.blockedAddress(parsed.host));
          }
        }

        return isNavigationAllowed(from, to, threadId, this.access);
      }
    );
    this.tabs.set(tabId, service);
    this.current.set(threadId, tabId);
    await service.startScreencast();

    const info = this.describeTab(tabId);
    this.emitEvent({ type: 'opened', byAgent, ...info });
    if (url) {
      await service.navigate(url);
    }

    return this.describeTab(tabId);
  }

  service(tabId: string): HeadlessBrowserService | undefined {
    return this.tabs.get(tabId);
  }

  /** The chat a tab belongs to. */
  threadOfTab(tabId: string): string | undefined {
    return this.tabs.get(tabId)?.stateObj.threadId;
  }

  list(threadId: string): BrowserTabInfo[] {
    return [...this.tabs.values()].filter((service) => service.stateObj.threadId === threadId).map((service) => this.describeTab(service.stateObj.id));
  }

  workingTabs(): BrowserTabInfo[] {
    return this.working
      .list()
      .filter((id) => this.tabs.has(id))
      .map((id) => this.describeTab(id));
  }

  endTurn(threadId: string): void {
    this.working.end(threadId);
  }

  isControlled(tabId: string): boolean {
    return this.controlled.has(tabId);
  }

  use(threadId: string, tabId?: string): { id: string; svc: HeadlessBrowserService } {
    const id = tabId && this.tabs.has(tabId) ? tabId : this.current.get(threadId);
    const service = id ? this.tabs.get(id) : undefined;
    if (!id || !service) {
      throw new Error('No browser tab is open in this chat.');
    }

    return { id, svc: service };
  }

  reveal(tabId: string, show: boolean): void {
    if (!this.tabs.has(tabId)) {
      return;
    }

    this.emitEvent({ type: show ? 'show' : 'hide', ...this.describeTab(tabId) });
  }

  control(tabId: string, on: boolean): void {
    if (on) {
      this.controlled.add(tabId);
    } else {
      this.controlled.delete(tabId);
    }

    this.emitEvent({ type: 'state', ...this.describeTab(tabId) });
  }

  async setBounds(tabId: string, rect: { x: number; y: number; width: number; height: number } | null): Promise<void> {
    const service = this.tabs.get(tabId);
    if (!service) {
      return;
    }

    if (!rect || rect.width <= 0 || rect.height <= 0) {
      service.stateObj.visible = false;
      this.syncScreencast(service);

      return;
    }

    service.stateObj.visible = true;
    await service.setViewport(rect.width, rect.height);
    this.syncScreencast(service);
  }

  async close(tabId: string): Promise<void> {
    const service = this.tabs.get(tabId);
    if (!service) {
      return;
    }

    this.working.drop(tabId);
    const info = this.describeTab(tabId);
    this.tabs.delete(tabId);
    this.busyN.delete(tabId);
    this.controlled.delete(tabId);
    await service.stopScreencast();
    await this.cdp?.send('Target.closeTarget', { targetId: service.stateObj.targetId }).catch(() => undefined);
    this.emitEvent({ type: 'closed', ...info });
  }

  async closeThread(threadId: string): Promise<void> {
    const ids = [...this.tabs.values()].filter((service) => service.stateObj.threadId === threadId).map((service) => service.stateObj.id);
    await Promise.all(ids.map((id) => this.close(id)));
  }

  async work<Result>(threadId: string, tabId: string | undefined, task: (page: WorkingPage) => Promise<Result>): Promise<Result> {
    const targetId = tabId && this.tabs.has(tabId) ? tabId : this.current.get(threadId);
    const opened =
      targetId && this.tabs.has(targetId)
        ? this.tabs.get(targetId)!
        : (await this.open(threadId, undefined, undefined, true), this.tabs.get(this.current.get(threadId)!)!);
    const id = opened.stateObj.id;
    if (this.controlled.has(id)) {
      throw new Error(`The user has taken over tab ${id}. Do not use it; use another tab or ask the user to hand it back.`);
    }

    this.busyN.set(id, (this.busyN.get(id) ?? 0) + 1);
    this.emitEvent({ type: 'state', ...this.describeTab(id) });
    this.working.use(threadId, id);
    try {
      return await task({ id, svc: opened, isLast: () => (this.busyN.get(id) ?? 1) <= 1 });
    } finally {
      this.busyN.set(id, Math.max(0, (this.busyN.get(id) ?? 1) - 1));
      if (this.tabs.has(id)) {
        this.emitEvent({ type: 'state', ...this.describeTab(id) });
      }
    }
  }

  /** Whether a tab is in use: being made, shown to the user, held by them, or worked in by the agent. */
  isBusy(): boolean {
    const isInUse = (service: HeadlessBrowserService) => {
      const { id, visible } = service.stateObj;

      return visible || this.controlled.has(id) || this.working.has(id) || (this.busyN.get(id) ?? 0) > 0;
    };

    return this.opening > 0 || [...this.tabs.values()].some(isInUse);
  }

  /** Ends Chrome for good: nothing starts it again through this manager. A Chrome that is still starting is ended by its own launch. */
  async destroy(): Promise<void> {
    this.isDestroyed = true;
    this.tabs.clear();
    const { cdp, launching } = this;
    this.cdp = null;
    this.launching = null;
    if (cdp) {
      await cdp.close();
    } else {
      await launching?.catch(() => undefined);
    }
  }
}
