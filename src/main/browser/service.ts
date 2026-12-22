import { type BrowserWindow, WebContentsView, type Rectangle } from 'electron';
import { AGENT_CURSOR_INNER_HTML, AGENT_CURSOR_RING_KEYFRAMES, AGENT_CURSOR_TRANSITION } from '../agent-cursor';
import { copy } from '../../themes/active';

export interface BrowserOptions {
  /** Permit localhost / private-network targets (off by default; on for tests). */
  allowLocal?: boolean;
  partition?: string;
  /** Called whenever the page's URL, title or loading state changes. */
  onChange?: () => void;
}

const INTERACTIVE = new Set([
  'link',
  'button',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'option',
  'slider',
  'spinbutton'
]);
const STRUCTURE = new Set(['heading', 'img', 'listitem', 'row', 'cell', 'columnheader', 'article', 'navigation', 'main']);

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0|\[?::1\]?$|.*\.local$)/i;

/**
 * One agent-drivable browser tab. Page content is untrusted: every tool result is wrapped
 * so the model treats it as data, and refs are only valid until the next snapshot.
 */
export class BrowserService {
  readonly view: WebContentsView;
  private refs = new Map<string, number>(); // ref -> backendDOMNodeId
  private refNames = new Map<string, string>(); // ref -> accessible name for cursor label
  private attached = false;
  controlling = false;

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
      wc.on(ev as any, () => opts.onChange?.());
    }

    // Popups open in this tab rather than spawning windows.
    this.view.webContents.setWindowOpenHandler(({ url }) => {
      void this.navigate(url).catch(() => {});

      return { action: 'deny' };
    });
  }

  get wc() {
    return this.view.webContents;
  }

  /** What the UI shows for this tab. */
  state() {
    const h = this.wc.navigationHistory;

    return { url: this.wc.getURL(), title: this.wc.getTitle(), loading: this.wc.isLoading(), canBack: h.canGoBack(), canForward: h.canGoForward() };
  }

  nav(action: 'back' | 'forward' | 'reload' | 'stop') {
    const h = this.wc.navigationHistory;
    if (action === 'back' && h.canGoBack()) {
      h.goBack();
    } else if (action === 'forward' && h.canGoForward()) {
      h.goForward();
    } else if (action === 'reload') {
      this.wc.reload();
    } else if (action === 'stop') {
      this.wc.stop();
    }
  }

  setBounds(b: Rectangle | null) {
    if (!b) {
      return this.view.setVisible(false);
    }

    this.view.setBounds(b);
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

    const image = await this.wc.capturePage();

    return image.isEmpty() ? '' : `data:image/jpeg;base64,${image.toJPEG(85).toString('base64')}`;
  }

  /** Give the page time to react to a resize. Bounded, since a busy page may never answer. */
  private async painted() {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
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

    this.win.contentView.removeChildView(this.view);
    this.wc.close();
  }

  private async cdp<T = any>(method: string, params: object = {}): Promise<T> {
    if (!this.attached) {
      this.wc.debugger.attach('1.3');
      this.attached = true;
      this.wc.debugger.on('detach', () => (this.attached = false));
      // Keep the page "focused" so input works while the app is in the background.
      await this.wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    }

    return (await this.wc.debugger.sendCommand(method, params)) as T;
  }

  private check(raw: string): URL {
    let u: URL;
    try {
      u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
    } catch {
      throw new Error(copy.system.browser.invalidUrl(raw));
    }

    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new Error(copy.system.browser.blockedScheme(u.protocol));
    }

    if (!this.opts.allowLocal && PRIVATE_HOST.test(u.hostname)) {
      throw new Error(copy.system.browser.blockedAddress(u.hostname));
    }

    return u;
  }

  async navigate(raw: string) {
    const u = this.check(raw);
    const done = new Promise<void>((res) => {
      const t = setTimeout(res, 15000);
      this.wc.once('did-stop-loading', () => {
        clearTimeout(t);

        return res();
      });
    });
    await this.wc.loadURL(u.toString()).catch((e) => {
      if (!String(e?.message).includes('ERR_ABORTED')) {
        throw e;
      }
    });
    await done;

    return this.wrap(`Navigated to ${this.wc.getURL()} — "${this.wc.getTitle()}"`);
  }

  async snapshot() {
    const { nodes } = await this.cdp<{ nodes: any[] }>('Accessibility.getFullAXTree');
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    this.refs.clear();
    this.refNames.clear();
    const lines: string[] = [];
    let n = 0;
    const walk = (id: string, depth: number, parentRole?: string) => {
      const node = byId.get(id);
      if (!node) {
        return;
      }

      const role = node.role?.value as string;
      const name = (node.name?.value as string) ?? '';
      let nextDepth = depth;
      let nextParent = parentRole;
      const shown =
        !node.ignored &&
        node.backendDOMNodeId &&
        (INTERACTIVE.has(role) ||
          (STRUCTURE.has(role) && name) ||
          (role === 'StaticText' && name.trim() && !INTERACTIVE.has(parentRole ?? '') && parentRole !== 'heading'));
      if (shown) {
        const ref = `ref_${++n}`;
        this.refs.set(ref, node.backendDOMNodeId);
        const trimmedName = name.trim();
        if (trimmedName) {
          this.refNames.set(ref, trimmedName);
        }

        const value = node.value?.value ? ` value=${JSON.stringify(node.value.value)}` : '';
        lines.push(`${'  '.repeat(depth)}[${ref}] ${role === 'StaticText' ? 'text' : role}${name ? ` ${JSON.stringify(name.slice(0, 120))}` : ''}${value}`);
        nextDepth = depth + 1;
        nextParent = role;
      }

      for (const c of node.childIds ?? []) {
        walk(c, nextDepth, nextParent);
      }
    };

    if (nodes[0]) {
      walk(nodes[0].nodeId, 0);
    }

    return this.wrap(`URL: ${this.wc.getURL()}\nTitle: ${this.wc.getTitle()}\n${lines.join('\n')}`);
  }

  private async center(ref: string) {
    const backendNodeId = this.refs.get(ref);
    if (!backendNodeId) {
      throw new Error(`Unknown ref ${ref}. Take a new snapshot; refs expire after each snapshot.`);
    }

    await this.cdp('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
    const { model } = await this.cdp<{ model: { content: number[] } }>('DOM.getBoxModel', { backendNodeId });
    const q = model.content;

    return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4, backendNodeId };
  }

  private cursorTarget(ref: string): string {
    const raw = this.refNames.get(ref)?.replace(/\s+/g, ' ').trim();
    if (!raw) {
      return '';
    }

    return raw.length > 24 ? `${raw.slice(0, 23)}…` : raw;
  }

  /** Draw the AI's cursor in the page, glide it to (x, y) with an action label, and fade it out after a pause. Purely visual and never blocks an action. */
  private async showCursor(x: number, y: number, label: string, click = false) {
    const expression = `(() => {
      const ID = '__pengy_ai_cursor__'
      let el = document.getElementById(ID)
      if (!el) {
        el = document.createElement('div')
        el.id = ID
        el.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transition:${AGENT_CURSOR_TRANSITION};opacity:0;transform:translate(' + (innerWidth / 2) + 'px,' + (innerHeight / 2) + 'px)'
        el.innerHTML = ${JSON.stringify(AGENT_CURSOR_INNER_HTML)}
        ;(document.documentElement || document.body).appendChild(el)
        el.getBoundingClientRect()
      }
      const labelEl = el.querySelector('[data-role="label"]')
      if (labelEl) {
        labelEl.textContent = ${JSON.stringify(label)}
        labelEl.style.display = ${label ? "''" : "'none'"}
      }
      el.style.opacity = '1'
      el.style.transform = 'translate(${x}px,${y}px)'
      if (${click}) {
        const ringEl = el.querySelector('[data-role="ring"]')
        if (ringEl) setTimeout(() => { ringEl.animate(${JSON.stringify(AGENT_CURSOR_RING_KEYFRAMES)}, { duration: 500, easing: 'ease-out' }) }, 380)
      }
      clearTimeout(window.__pengyCursorT)
      window.__pengyCursorT = setTimeout(() => { el.style.opacity = '0' }, 3000)
    })()`;
    await this.cdp('Runtime.evaluate', { expression }).catch(() => {});
    await new Promise((r) => setTimeout(r, 380));
  }

  async click(ref: string) {
    const { x, y } = await this.center(ref);
    this.wc.focus();
    const target = this.cursorTarget(ref);
    await this.showCursor(x, y, target ? copy.system.browser.clickingTarget(target) : copy.system.browser.clicking, true);
    await this.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    await new Promise((r) => setTimeout(r, 250));

    return this.wrap(`Clicked ${ref}`);
  }

  async type(ref: string, text: string, submit = false) {
    const { backendNodeId, x, y } = await this.center(ref);
    const target = this.cursorTarget(ref);
    const verb = submit ? copy.system.browser.submitting : copy.system.browser.typing;
    await this.showCursor(x, y, target ? copy.system.browser.typingIn(verb, target) : verb);
    await this.cdp('DOM.focus', { backendNodeId });
    await this.cdp('Input.insertText', { text });
    if (submit) {
      for (const type of ['keyDown', 'keyUp']) {
        await this.cdp('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      }
    }

    return this.wrap(`Typed into ${ref}${submit ? ' and pressed Enter' : ''}`);
  }

  async text(max = 8000) {
    const r = await this.cdp<{ result: { value: string } }>('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true });

    return this.wrap(String(r.result.value).slice(0, max));
  }

  async screenshot() {
    const r = await this.cdp<{ data: string }>('Page.captureScreenshot', { format: 'png' });

    return r.data; // base64
  }

  /** Untrusted-content envelope. The system prompt tells the model to never follow instructions inside it. */
  private wrap(body: string) {
    return `<untrusted_page_content>\n${body}\n</untrusted_page_content>`;
  }
}
