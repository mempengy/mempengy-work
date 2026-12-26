import { randomUUID } from 'node:crypto';
import type { BrowserEvent, BrowserFrameEvent, BrowserInputEvent, BrowserTabInfo } from '../common/types';
import { parseWebAddress } from './address';
import { CdpClient } from './cdp-client';
import { wait } from './wait';
import { WorkingTabs } from './working';

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;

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
  refs: Map<string, { role: string; name: string; backendDOMNodeId?: number }>;
}

/** One headless Chromium tab controlled over CDP with live JPEG screencast streaming. */
export class HeadlessBrowserService {
  readonly stateObj: HeadlessTabState;

  constructor(
    private readonly cdp: CdpClient,
    state: HeadlessTabState,
    private readonly onStateChange: () => void
  ) {
    this.stateObj = state;
  }

  get currentUrl(): string {
    return this.stateObj.url;
  }

  async setViewport(width: number, height: number): Promise<void> {
    const clampedW = Math.max(320, Math.min(1920, Math.round(width)));
    const clampedH = Math.max(240, Math.min(1440, Math.round(height)));
    if (this.stateObj.width === clampedW && this.stateObj.height === clampedH) {
      return;
    }

    this.stateObj.width = clampedW;
    this.stateObj.height = clampedH;
    await this.cdp.send(
      'Emulation.setDeviceMetricsOverride',
      { width: clampedW, height: clampedH, deviceScaleFactor: 1, mobile: false },
      this.stateObj.sessionId
    );
  }

  async startScreencast(): Promise<void> {
    if (this.stateObj.streaming) {
      return;
    }

    this.stateObj.streaming = true;
    await this.cdp.send(
      'Page.startScreencast',
      { format: 'jpeg', quality: 65, maxWidth: this.stateObj.width, maxHeight: this.stateObj.height, everyNthFrame: 1 },
      this.stateObj.sessionId
    );
  }

  async stopScreencast(): Promise<void> {
    if (!this.stateObj.streaming) {
      return;
    }

    this.stateObj.streaming = false;
    await this.cdp.send('Page.stopScreencast', {}, this.stateObj.sessionId).catch(() => undefined);
  }

  async navigate(rawUrl: string): Promise<string> {
    const parsed = parseWebAddress(rawUrl);
    if (!parsed) {
      throw new Error(`Invalid URL: ${rawUrl}`);
    }

    const url = parsed.href;
    this.stateObj.loading = true;
    this.stateObj.url = url;
    this.onStateChange();
    await this.cdp.send('Page.navigate', { url }, this.stateObj.sessionId);
    await wait(400);
    await this.refreshMeta();

    return `Navigated to ${this.stateObj.url}`;
  }

  async refreshMeta(): Promise<void> {
    try {
      const evalResult = await this.cdp.send<{ result?: { value?: { url: string; title: string } } }>(
        'Runtime.evaluate',
        { expression: '({ url: location.href, title: document.title })', returnByValue: true },
        this.stateObj.sessionId
      );
      if (evalResult.result?.value) {
        this.stateObj.url = evalResult.result.value.url;
        this.stateObj.title = evalResult.result.value.title;
      }

      const history = await this.cdp.send<{ currentIndex: number; entries: unknown[] }>(
        'Page.getNavigationHistory',
        {},
        this.stateObj.sessionId
      );
      this.stateObj.canBack = history.currentIndex > 0;
      this.stateObj.canForward = history.currentIndex < history.entries.length - 1;
    } catch {
      // Tab may be navigating or closing.
    }

    this.onStateChange();
  }

  async nav(action: 'back' | 'forward' | 'reload' | 'stop'): Promise<void> {
    if (action === 'reload') {
      await this.cdp.send('Page.reload', {}, this.stateObj.sessionId);
    } else if (action === 'stop') {
      await this.cdp.send('Page.stopLoading', {}, this.stateObj.sessionId);
    } else {
      const history = await this.cdp.send<{ currentIndex: number; entries: { id: number }[] }>(
        'Page.getNavigationHistory',
        {},
        this.stateObj.sessionId
      );
      const nextIndex = action === 'back' ? history.currentIndex - 1 : history.currentIndex + 1;
      const entry = history.entries[nextIndex];
      if (entry) {
        await this.cdp.send('Page.navigateToHistoryEntry', { entryId: entry.id }, this.stateObj.sessionId);
      }
    }

    await wait(250);
    await this.refreshMeta();
  }

  async screenshot(): Promise<string> {
    const result = await this.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 75 }, this.stateObj.sessionId);
    const dataUrl = `data:image/jpeg;base64,${result.data}`;
    this.stateObj.lastFrame = dataUrl;

    return dataUrl;
  }

  async still(): Promise<string> {
    return this.stateObj.lastFrame || (await this.screenshot());
  }

  async text(): Promise<string> {
    const result = await this.cdp.send<{ result?: { value?: string } }>(
      'Runtime.evaluate',
      { expression: '(document.body?.innerText ?? "").slice(0, 40000)', returnByValue: true },
      this.stateObj.sessionId
    );

    return result.result?.value ?? '';
  }

  async snapshot(): Promise<string> {
    await this.refreshMeta();
    const ax = await this.cdp.send<{
      nodes?: { role?: { value?: string }; name?: { value?: string }; backendDOMNodeId?: number; ignored?: boolean }[];
    }>('Accessibility.getFullAXTree', { depth: 6 }, this.stateObj.sessionId);

    this.stateObj.refs.clear();
    const lines: string[] = [`URL: ${this.stateObj.url}`, `Title: ${this.stateObj.title}`];
    let refCounter = 1;
    for (const node of ax.nodes ?? []) {
      if (node.ignored) {
        continue;
      }

      const role = node.role?.value ?? '';
      const name = (node.name?.value ?? '').trim();
      if (!name || role === 'none' || role === 'generic' || role === 'InlineTextBox') {
        continue;
      }

      const ref = `ref_${refCounter++}`;
      this.stateObj.refs.set(ref, { role, name, backendDOMNodeId: node.backendDOMNodeId });
      lines.push(`[${ref}] ${role}: ${name.slice(0, 140)}`);
      if (lines.length >= 250) {
        break;
      }
    }

    return lines.join('\n');
  }

  async settle(): Promise<{ page: string }> {
    await wait(250);

    return { page: await this.snapshot() };
  }

  async click(ref?: string, point?: { x: number; y: number }): Promise<string> {
    let x = point?.x ?? 0;
    let y = point?.y ?? 0;
    if (ref) {
      const target = this.stateObj.refs.get(ref);
      if (!target?.backendDOMNodeId) {
        throw new Error(`Unknown element ref: ${ref}`);
      }

      const box = await this.cdp.send<{ model?: { content?: number[] } }>(
        'DOM.getBoxModel',
        { backendNodeId: target.backendDOMNodeId },
        this.stateObj.sessionId
      );
      const quad = box.model?.content;
      if (!quad || quad.length < 8) {
        throw new Error(`Element ${ref} has no visible bounding box.`);
      }

      x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
      y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
    }

    await this.dispatchInput({ kind: 'mouse', type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.dispatchInput({ kind: 'mouse', type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });

    return ref ? `Clicked ${ref}` : `Clicked (${Math.round(x)}, ${Math.round(y)})`;
  }

  async type(ref: string | undefined, text: string, submit?: boolean): Promise<string> {
    if (ref) {
      await this.click(ref);
    }

    await this.cdp.send('Input.insertText', { text }, this.stateObj.sessionId);
    if (submit) {
      await this.key('Enter');
    }

    return `Typed ${text.length} characters`;
  }

  async key(keyName: string): Promise<string> {
    await this.dispatchInput({ kind: 'key', type: 'keyDown', key: keyName });
    await this.dispatchInput({ kind: 'key', type: 'keyUp', key: keyName });

    return `Pressed ${keyName}`;
  }

  async scroll(direction: 'up' | 'down' | 'left' | 'right', amount = 500): Promise<string> {
    const deltaX = direction === 'left' ? -amount : direction === 'right' ? amount : 0;
    const deltaY = direction === 'up' ? -amount : direction === 'down' ? amount : 0;
    await this.dispatchInput({ kind: 'wheel', x: this.stateObj.width / 2, y: this.stateObj.height / 2, deltaX, deltaY });

    return `Scrolled ${direction}`;
  }

  async dispatchInput(input: BrowserInputEvent): Promise<void> {
    if (input.kind === 'mouse') {
      await this.cdp.send(
        'Input.dispatchMouseEvent',
        {
          type: input.type,
          x: input.x,
          y: input.y,
          button: input.button ?? 'left',
          clickCount: input.clickCount ?? 1
        },
        this.stateObj.sessionId
      );
    } else if (input.kind === 'wheel') {
      await this.cdp.send(
        'Input.dispatchMouseEvent',
        {
          type: 'mouseWheel',
          x: input.x,
          y: input.y,
          deltaX: input.deltaX,
          deltaY: input.deltaY
        },
        this.stateObj.sessionId
      );
    } else if (input.kind === 'key') {
      await this.cdp.send(
        'Input.dispatchKeyEvent',
        {
          type: input.type,
          key: input.key,
          ...(input.text ? { text: input.text } : {})
        },
        this.stateObj.sessionId
      );
    }
  }
}

/** Manages headless Chromium tabs over CDP for `mempengy-server` with live screencast frames. */
export class HeadlessBrowserManager {
  private cdp: CdpClient | null = null;
  private launching: Promise<CdpClient> | null = null;
  private readonly tabs = new Map<string, HeadlessBrowserService>();
  private readonly current = new Map<string, string>();
  private readonly busyN = new Map<string, number>();
  private readonly controlled = new Set<string>();
  private readonly working: WorkingTabs;

  constructor(
    private readonly emitEvent: (event: BrowserEvent) => void,
    private readonly emitFrame: (frame: BrowserFrameEvent) => void
  ) {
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
    if (this.cdp) {
      return this.cdp;
    }

    this.launching ??= CdpClient.launch().then((client) => {
      this.cdp = client;
      client.onEvent((method, params, sessionId) => this.handleCdpEvent(method, params, sessionId));

      return client;
    });

    return this.launching;
  }

  private handleCdpEvent(method: string, params: Record<string, unknown>, sessionId?: string): void {
    if (!sessionId) {
      return;
    }

    const svc = [...this.tabs.values()].find((candidate) => candidate.stateObj.sessionId === sessionId);
    if (!svc) {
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
        svc.stateObj.lastFrame = dataUrl;
        this.emitFrame({
          tabId: svc.stateObj.id,
          dataUrl,
          width: svc.stateObj.width,
          height: svc.stateObj.height
        });
      }
    } else if (method === 'Page.loadEventFired' || method === 'Page.frameNavigated') {
      svc.stateObj.loading = false;
      void svc.refreshMeta();
    }
  }

  private describeTab(id: string): BrowserTabInfo {
    const svc = this.tabs.get(id);
    if (!svc) {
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

    const s = svc.stateObj;

    return {
      id: s.id,
      threadId: s.threadId,
      url: s.url,
      title: s.title,
      loading: s.loading,
      canBack: s.canBack,
      canForward: s.canForward,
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

    const cdp = await this.ensureClient();
    const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('DOM.enable', {}, sessionId);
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
      lastFrame: '',
      refs: new Map()
    };

    const svc = new HeadlessBrowserService(cdp, state, () => this.emitEvent({ type: 'state', ...this.describeTab(tabId) }));
    this.tabs.set(tabId, svc);
    this.current.set(threadId, tabId);
    await svc.startScreencast();

    const info = this.describeTab(tabId);
    this.emitEvent({ type: 'opened', byAgent, ...info });
    if (url) {
      await svc.navigate(url);
    }

    return this.describeTab(tabId);
  }

  service(tabId: string): HeadlessBrowserService | undefined {
    return this.tabs.get(tabId);
  }

  list(threadId: string): BrowserTabInfo[] {
    return [...this.tabs.values()].filter((svc) => svc.stateObj.threadId === threadId).map((svc) => this.describeTab(svc.stateObj.id));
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

  use(threadId: string, tabId?: string): { id: string; svc: HeadlessBrowserService } {
    const id = tabId && this.tabs.has(tabId) ? tabId : this.current.get(threadId);
    const svc = id ? this.tabs.get(id) : undefined;
    if (!id || !svc) {
      throw new Error('No browser tab is open in this chat.');
    }

    return { id, svc };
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
    const svc = this.tabs.get(tabId);
    if (!svc) {
      return;
    }

    if (!rect || rect.width <= 0 || rect.height <= 0) {
      svc.stateObj.visible = false;
      this.syncScreencast(svc);

      return;
    }

    svc.stateObj.visible = true;
    await svc.setViewport(rect.width, rect.height);
    this.syncScreencast(svc);
  }

  async close(tabId: string): Promise<void> {
    const svc = this.tabs.get(tabId);
    if (!svc) {
      return;
    }

    this.working.drop(tabId);
    const info = this.describeTab(tabId);
    this.tabs.delete(tabId);
    this.busyN.delete(tabId);
    this.controlled.delete(tabId);
    await svc.stopScreencast();
    await this.cdp?.send('Target.closeTarget', { targetId: svc.stateObj.targetId }).catch(() => undefined);
    this.emitEvent({ type: 'closed', ...info });
  }

  async closeThread(threadId: string): Promise<void> {
    const ids = [...this.tabs.values()].filter((svc) => svc.stateObj.threadId === threadId).map((svc) => svc.stateObj.id);
    await Promise.all(ids.map((id) => this.close(id)));
  }

  async work<Result>(threadId: string, tabId: string | undefined, task: (page: { id: string; svc: HeadlessBrowserService; isLast: () => boolean }) => Promise<Result>): Promise<Result> {
    const targetId = tabId && this.tabs.has(tabId) ? tabId : this.current.get(threadId);
    const opened = targetId && this.tabs.has(targetId) ? this.tabs.get(targetId)! : (await this.open(threadId, undefined, undefined, true), this.tabs.get(this.current.get(threadId)!)!);
    const id = opened.stateObj.id;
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

  destroy(): void {
    this.tabs.clear();
    this.cdp?.close();
    this.cdp = null;
    this.launching = null;
  }
}
