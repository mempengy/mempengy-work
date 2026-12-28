import { type BrowserWindow, WebContentsView, type Rectangle } from 'electron';

import { copy as browserCopy } from '@mempengy/shared/features/browser/copy';
import type { BrowserPage } from './contract';
import { openGate, TabGuard, type TabGate } from './gate';
import { wait, waitForText } from './wait';
import { PageCursor } from './cursor';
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
import { boxOf, takeShot, type Shot } from './shot';
import { PageTree, type AccessibilityNode, type PageRead } from './tree';

export interface BrowserOptions {
  /** Permit any localhost / private-network target and put no guard on requests (off by default; on for tests). */
  allowLocal?: boolean;
  /** How the tab reaches this machine, given by the manager that knows the tab's chat. Without it, nothing local is reachable. */
  gate?: TabGate;
  partition?: string;
  /** Called whenever the page's URL, title or loading state changes. */
  onChange?: () => void;
}

/** The size of the page in a tab that is not in the pane. */
const VIEWPORT = { width: 1280, height: 800 };

const SETTLE_DELAYS_MS = [150, 200, 300, 500]; // before each read of the page after an action

/** One agent-drivable browser tab. Page content is untrusted: it is wrapped so the model treats it as data. */
/** The longest a picture of the page is waited for. */
const STILL_WAIT_MS = 600;

export class BrowserService implements BrowserPage {
  readonly view: WebContentsView;
  readonly tree = new PageTree();
  readonly cursor = new PageCursor(() => this.wc);
  /** Image pixels for each CSS pixel of the last screenshot of the viewport, and the width it was of. */
  private shot: { scale: number; width: number } | null = null;
  private isInPane = false;
  private attached = false;
  controlling = false;
  readonly gate: TabGuard;

  constructor(
    private win: BrowserWindow,
    private opts: BrowserOptions = {}
  ) {
    this.view = new WebContentsView({
      webPreferences: { partition: opts.partition ?? 'persist:pengy-browser', sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    win.contentView.addChildView(this.view);
    this.view.setVisible(false);
    const wc = this.view.webContents;
    for (const ev of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading'] as const) {
      (wc as NodeJS.EventEmitter).on(ev, () => opts.onChange?.());
    }

    wc.on('did-navigate', () => {
      this.tree.forget();
      this.shot = null;
    });
    wc.on('did-finish-load', () => void this.cursor.restore());

    this.gate = new TabGuard(wc, opts.gate ?? openGate(opts.allowLocal), (url) => this.navigate(url));
  }

  get wc() {
    return this.view.webContents;
  }

  get currentUrl(): string {
    return this.wc.getURL();
  }

  /** What the UI shows for this tab. */
  state() {
    const history = this.wc.navigationHistory;

    return {
      url: this.gate.address(),
      title: this.wc.getTitle(),
      loading: this.wc.isLoading(),
      canBack: history.canGoBack(),
      canForward: history.canGoForward()
    };
  }

  nav(action: 'back' | 'forward' | 'reload' | 'stop') {
    const history = this.wc.navigationHistory;
    if (action === 'back' && history.canGoBack()) {
      history.goBack();
    } else if (action === 'forward' && history.canGoForward()) {
      history.goForward();
    } else if (action === 'reload') {
      this.wc.reload();
    } else if (action === 'stop') {
      this.wc.stop();
    }
  }

  isIn(win: BrowserWindow) {
    return this.win === win;
  }

  /** Whether the user has the page in a pane. */
  get isShown() {
    return this.isInPane;
  }

  /** Puts the page in another window. */
  moveTo(win: BrowserWindow) {
    if (this.isIn(win)) {
      return;
    }

    this.leaveWindow();
    win.contentView.addChildView(this.view);
    this.win = win;
  }

  private leaveWindow() {
    if (!this.win.isDestroyed()) {
      this.win.contentView.removeChildView(this.view);
    }
  }

  setBounds(bounds: Rectangle | null) {
    this.isInPane = !!bounds;
    if (!bounds) {
      return this.view.setVisible(false);
    }

    this.view.setBounds(bounds);
    this.view.setVisible(true);
  }

  /**
   * A JPEG of the page for the UI to show while it resizes a tab. With `size`, the view is first resized out of sight,
   * so the image is of the new layout. It is parked with one pixel inside the window: a view wholly outside it (or
   * hidden) does not lay out again.
   */
  async still(size?: { width: number; height: number }): Promise<string> {
    if (size) {
      const [width, height] = this.win.getContentSize();
      this.view.setBounds({ x: width - 1, y: height - 1, ...size });
      this.view.setVisible(true);
      await this.painted();
    }

    // A page that is still loading, or a view with no place yet, may never hand a picture back; the caller must not wait for ever.
    const image = await Promise.race([this.wc.capturePage(), new Promise<undefined>((resolve) => setTimeout(resolve, STILL_WAIT_MS))]);

    return !image || image.isEmpty() ? '' : `data:image/jpeg;base64,${image.toJPEG(85).toString('base64')}`;
  }

  /** Give the page time to react to a resize. Bounded, since a busy page may never answer. */
  private async painted() {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const frames = this.wc.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))').catch(() => {});
    await wait(100);
    await Promise.race([frames, wait(400)]);
  }

  destroy() {
    if (this.wc.isDestroyed()) {
      return;
    }

    if (this.attached) {
      this.wc.debugger.detach();
    }

    this.leaveWindow();
    this.wc.close();
  }

  private async cdp<Result = unknown>(method: string, params: object = {}): Promise<Result> {
    if (!this.attached) {
      this.wc.debugger.attach('1.3');
      this.attached = true;
      this.wc.debugger.on('detach', () => (this.attached = false));
      // Keep the page "focused" so input works while the app is in the background.
      await this.wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    }

    return (await this.wc.debugger.sendCommand(method, params)) as Result;
  }

  async navigate(raw: string) {
    const url = await this.gate.resolve(raw);
    const done = this.loaded();
    await this.wc.loadURL(url.toString()).catch((e) => this.gate.checkLoadError(e, url.host));
    await done;

    return this.wrap(`Navigated to ${this.gate.address()} — "${this.wc.getTitle()}"${this.gate.tellBlocked()}`);
  }

  private loaded(): Promise<void> {
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.wc.off('did-stop-loading', finish);
        resolve();
      };

      const timer = setTimeout(finish, 15000);
      this.wc.on('did-stop-loading', finish);
    });
  }

  /**
   * Runs the agent's work with the page laid out and painted. A tab that is not in the pane has no size and cannot be drawn, so
   * it is put at a normal size with one pixel inside the window, and hidden again afterwards.
   */
  async onStage<Result>(work: () => Promise<Result>): Promise<Result> {
    if (this.isInPane) {
      return work();
    }

    const [width, height] = this.win.getContentSize();
    this.view.setBounds({ x: width - 1, y: height - 1, ...VIEWPORT });
    this.view.setVisible(true);
    try {
      // A tab that has loaded nothing has nothing to paint.
      if (this.wc.getURL()) {
        await this.painted();
      }

      return await work();
    } finally {
      // Unless the user opened it in the pane meanwhile.
      if (!this.isInPane && !this.wc.isDestroyed()) {
        this.view.setVisible(false);
      }
    }
  }

  private readonly send: Send = (method, params) => this.cdp(method, params);

  private async read(): Promise<PageRead> {
    const { nodes } = await this.cdp<{ nodes: AccessibilityNode[] }>('Accessibility.getFullAXTree');

    return this.tree.read(nodes);
  }

  private describePage(text: string): string {
    return this.wrap(`URL: ${this.gate.address()}\nTitle: ${this.wc.getTitle()}${this.gate.tellBlocked()}\n${text}`);
  }

  async snapshot() {
    const { text } = await this.read();

    return this.describePage(text);
  }

  /** The page once it stops loading and changing. */
  async settle(): Promise<PageRead & { page: string }> {
    let previous: PageRead | undefined;
    for (const delay of SETTLE_DELAYS_MS) {
      await wait(delay);
      if (this.wc.isLoading()) {
        await this.loaded();
      }

      const next = await this.read();
      const isSettled = previous?.text === next.text;
      previous = next;
      if (isSettled) {
        break;
      }
    }

    return { ...previous!, page: this.describePage(previous!.text) };
  }

  private labelFor(verb: string, name: string): string {
    const target = name.length > 24 ? `${name.slice(0, 23)}…` : name;

    return target ? browserCopy.system.typingIn(verb, target) : verb;
  }

  /** Scrolls to an element and shows the cursor going there. */
  private async aim(ref: string, verb: string, isClick = false) {
    const backendNodeId = this.tree.nodeOf(ref);
    const point = await centreOf(this.send, backendNodeId);
    await this.cursor.move({ ...point, label: this.labelFor(verb, this.tree.nameOf(ref)), isClick });

    return { backendNodeId, point };
  }

  /** An element by ref, or a point of the last screenshot. */
  async click(target: string | Point): Promise<string> {
    // Only a page the user can see takes the keyboard: one parked out of the way must not take their typing.
    if (this.isInPane) {
      this.wc.focus();
    }

    if (typeof target !== 'string') {
      return this.clickPoint(target);
    }

    const name = this.tree.nameOf(target);
    const backendNodeId = this.tree.nodeOf(target);
    const point = await centreOf(this.send, backendNodeId);
    await checkUncovered(this.send, backendNodeId, point);
    await this.cursor.move({ ...point, label: name ? browserCopy.system.clickingTarget(name.slice(0, 24)) : browserCopy.system.clicking, isClick: true });
    await clickAt(this.send, point);

    return `Clicked ${target}`;
  }

  private async clickPoint({ x, y }: Point): Promise<string> {
    const width = await this.evaluate<number>('innerWidth');
    if (!this.shot || this.shot.width !== width) {
      throw new Error('Take a screenshot of the visible page first: x and y are pixels of it.');
    }

    const point = { x: x / this.shot.scale, y: y / this.shot.scale };
    const name = await nameAt(this.send, point);
    await this.cursor.move({ ...point, label: this.labelFor(browserCopy.system.clicking, name), isClick: true });
    await clickAt(this.send, point);

    return `Clicked at ${x}, ${y}${name ? ` (${JSON.stringify(name.slice(0, 80))})` : ''}`;
  }

  async type(ref: string, text: string, submit = false, append = false): Promise<string> {
    const { backendNodeId } = await this.aim(ref, submit ? browserCopy.system.submitting : browserCopy.system.typing);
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
    const { backendNodeId } = await this.aim(ref, browserCopy.system.choosing);
    await chooseOption(this.send, backendNodeId, option);

    return `Chose ${JSON.stringify(option)} in ${ref}`;
  }

  /** Most of a screenful at a time, over an element or the middle of the page. */
  async scroll(direction: 'up' | 'down' | 'left' | 'right', ref?: string): Promise<string> {
    const [width, height] = await this.evaluate<[number, number]>('[innerWidth, innerHeight]');
    const point = ref ? await centreOf(this.send, this.tree.nodeOf(ref)) : { x: width / 2, y: height / 2 };
    const sign = direction === 'up' || direction === 'left' ? -1 : 1;
    const isSideways = direction === 'left' || direction === 'right';
    await this.cursor.move({ ...point, label: browserCopy.system.scrolling });
    await this.cdp('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      ...point,
      deltaX: isSideways ? sign * width * 0.8 : 0,
      deltaY: isSideways ? 0 : sign * height * 0.8
    });

    return `Scrolled ${direction}`;
  }

  async back(): Promise<string> {
    if (!this.wc.navigationHistory.canGoBack()) {
      throw new Error('There is no earlier page in this tab.');
    }

    const done = this.loaded();
    this.wc.navigationHistory.goBack();
    await done;

    return `Went back to ${this.gate.address()}`;
  }

  waitFor(text: string, seconds: number, signal?: AbortSignal): Promise<boolean> {
    return waitForText(() => this.evaluate<string>('document.body?.innerText ?? ""'), text, { seconds, signal });
  }

  async submitLabel(ref?: string): Promise<string> {
    return ref ? callOn<string>(this.send, this.tree.nodeOf(ref), SUBMIT_LABEL) : this.evaluate<string>(`(${SUBMIT_LABEL}).call(null)`);
  }

  private async evaluate<Result>(expression: string): Promise<Result> {
    const evaluation = await this.cdp<{ result: { value: Result } }>('Runtime.evaluate', { expression, returnByValue: true });

    return evaluation.result.value;
  }

  /** The visible page, one element, or the whole page, as the model sees it. The cursor is left out. */
  async look({ ref, fullPage }: { ref?: string; fullPage?: boolean } = {}): Promise<Shot> {
    const element = ref ? await boxOf(this.send, this.tree.nodeOf(ref)) : undefined;
    const [width, height, fullHeight] = await this.evaluate<[number, number, number]>('[innerWidth, innerHeight, document.documentElement.scrollHeight]');
    await this.cursor.setVisible(false);
    try {
      await this.painted();
      const { shot, scale } = await takeShot(this.wc, this.send, { element, isFullPage: fullPage, width, height, fullHeight });
      if (shot.isClickable) {
        this.shot = { scale, width };
      }

      return shot;
    } finally {
      await this.cursor.setVisible(true);
    }
  }

  async text(max = 8000) {
    return this.wrap(String(await this.evaluate<string>('document.body.innerText')).slice(0, max));
  }

  async screenshot() {
    if (this.wc.isDestroyed() || !this.wc.getURL()) {
      return '';
    }

    // oxlint-disable-next-line id-denylist -- the field name in the DevTools protocol's reply
    const screenshot = await this.cdp<{ data: string }>('Page.captureScreenshot', { format: 'png' });

    return screenshot.data; // base64
  }

  /** Untrusted-content envelope. The system prompt tells the model to never follow instructions inside it. */
  private wrap(body: string) {
    return `<untrusted_page_content>\n${body}\n</untrusted_page_content>`;
  }
}
