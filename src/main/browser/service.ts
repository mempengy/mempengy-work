import { BrowserWindow, WebContentsView, type Rectangle } from 'electron'

export interface BrowserOptions {
  /** Permit localhost / private-network targets (off by default; on for tests). */
  allowLocal?: boolean
  partition?: string
  /** Called whenever the page's URL, title or loading state changes. */
  onChange?: () => void
}

const INTERACTIVE = new Set(['link', 'button', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'slider', 'spinbutton'])
const STRUCTURE = new Set(['heading', 'img', 'listitem', 'row', 'cell', 'columnheader', 'article', 'navigation', 'main'])

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0|\[?::1\]?$|.*\.local$)/i

/**
 * One agent-drivable browser tab. Page content is untrusted: every tool result is wrapped
 * so the model treats it as data, and refs are only valid until the next snapshot.
 */
export class BrowserService {
  readonly view: WebContentsView
  private refs = new Map<string, number>() // ref -> backendDOMNodeId
  private attached = false
  controlling = false

  constructor(
    private win: BrowserWindow,
    private opts: BrowserOptions = {}
  ) {
    this.view = new WebContentsView({
      webPreferences: { partition: opts.partition ?? 'persist:pengy-browser', sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    win.contentView.addChildView(this.view)
    this.view.setVisible(false)
    const wc = this.view.webContents
    for (const ev of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading'] as const) wc.on(ev as any, () => opts.onChange?.())
    // Popups open in this tab rather than spawning windows.
    this.view.webContents.setWindowOpenHandler(({ url }) => {
      void this.navigate(url).catch(() => {})
      return { action: 'deny' }
    })
  }

  get wc() {
    return this.view.webContents
  }

  /** What the UI shows for this tab. */
  state() {
    const h = this.wc.navigationHistory
    return { url: this.wc.getURL(), title: this.wc.getTitle(), loading: this.wc.isLoading(), canBack: h.canGoBack(), canForward: h.canGoForward() }
  }

  nav(action: 'back' | 'forward' | 'reload' | 'stop') {
    const h = this.wc.navigationHistory
    if (action === 'back' && h.canGoBack()) h.goBack()
    else if (action === 'forward' && h.canGoForward()) h.goForward()
    else if (action === 'reload') this.wc.reload()
    else if (action === 'stop') this.wc.stop()
  }

  setBounds(b: Rectangle | null) {
    if (!b) return this.view.setVisible(false)
    this.view.setBounds(b)
    this.view.setVisible(true)
  }

  destroy() {
    if (this.wc.isDestroyed()) return
    if (this.attached) this.wc.debugger.detach()
    this.win.contentView.removeChildView(this.view)
    this.wc.close()
  }

  private async cdp<T = any>(method: string, params: object = {}): Promise<T> {
    if (!this.attached) {
      this.wc.debugger.attach('1.3')
      this.attached = true
      this.wc.debugger.on('detach', () => (this.attached = false))
      // Keep the page "focused" so input works while the app is in the background.
      await this.wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
    }
    return (await this.wc.debugger.sendCommand(method, params)) as T
  }

  private check(raw: string): URL {
    let u: URL
    try {
      u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`)
    } catch {
      throw new Error(`Invalid URL: ${raw}`)
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`Blocked scheme ${u.protocol} (only http/https)`)
    if (!this.opts.allowLocal && PRIVATE_HOST.test(u.hostname)) throw new Error(`Blocked local/private address ${u.hostname}`)
    return u
  }

  async navigate(raw: string) {
    const u = this.check(raw)
    const done = new Promise<void>((res) => {
      const t = setTimeout(res, 15000)
      this.wc.once('did-stop-loading', () => (clearTimeout(t), res()))
    })
    await this.wc.loadURL(u.toString()).catch((e) => {
      if (!String(e?.message).includes('ERR_ABORTED')) throw e
    })
    await done
    return this.wrap(`Navigated to ${this.wc.getURL()} — "${this.wc.getTitle()}"`)
  }

  async snapshot() {
    const { nodes } = await this.cdp<{ nodes: any[] }>('Accessibility.getFullAXTree')
    const byId = new Map(nodes.map((n) => [n.nodeId, n]))
    this.refs.clear()
    const lines: string[] = []
    let n = 0
    const walk = (id: string, depth: number, parentRole?: string) => {
      const node = byId.get(id)
      if (!node) return
      const role = node.role?.value as string
      const name = (node.name?.value as string) ?? ''
      let nextDepth = depth
      let nextParent = parentRole
      const shown =
        !node.ignored &&
        node.backendDOMNodeId &&
        (INTERACTIVE.has(role) || (STRUCTURE.has(role) && name) || (role === 'StaticText' && name.trim() && !INTERACTIVE.has(parentRole ?? '') && parentRole !== 'heading'))
      if (shown) {
        const ref = `ref_${++n}`
        this.refs.set(ref, node.backendDOMNodeId)
        const value = node.value?.value ? ` value=${JSON.stringify(node.value.value)}` : ''
        lines.push(`${'  '.repeat(depth)}[${ref}] ${role === 'StaticText' ? 'text' : role}${name ? ` ${JSON.stringify(name.slice(0, 120))}` : ''}${value}`)
        nextDepth = depth + 1
        nextParent = role
      }
      for (const c of node.childIds ?? []) walk(c, nextDepth, nextParent)
    }
    if (nodes[0]) walk(nodes[0].nodeId, 0)
    return this.wrap(`URL: ${this.wc.getURL()}\nTitle: ${this.wc.getTitle()}\n${lines.join('\n')}`)
  }

  private async center(ref: string) {
    const backendNodeId = this.refs.get(ref)
    if (!backendNodeId) throw new Error(`Unknown ref ${ref}. Take a new snapshot; refs expire after each snapshot.`)
    await this.cdp('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {})
    const { model } = await this.cdp<{ model: { content: number[] } }>('DOM.getBoxModel', { backendNodeId })
    const q = model.content
    return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4, backendNodeId }
  }

  /** Draw the AI's cursor in the page, glide it to (x, y), and fade it out after a pause. Purely visual and never blocks an action. */
  private async showCursor(x: number, y: number, click = false) {
    const expression = `(() => {
      const ID = '__pengy_ai_cursor__'
      let el = document.getElementById(ID)
      if (!el) {
        el = document.createElement('div')
        el.id = ID
        el.style.cssText = 'position:fixed;left:0;top:0;width:24px;height:24px;z-index:2147483647;pointer-events:none;transition:transform .35s cubic-bezier(.2,.8,.2,1),opacity .3s;opacity:0;filter:drop-shadow(0 1px 2px rgba(0,0,0,.4));transform:translate(' + (innerWidth / 2) + 'px,' + (innerHeight / 2) + 'px)'
        el.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24"><path d="M3 2l7.5 19 2.6-7.9L21 10.5z" fill="#d97757" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>'
        ;(document.documentElement || document.body).appendChild(el)
        el.getBoundingClientRect()
      }
      el.style.opacity = '1'
      el.style.transform = 'translate(${x}px,${y}px)'
      if (${click}) {
        const r = document.createElement('div')
        r.style.cssText = 'position:fixed;left:${x - 14}px;top:${y - 14}px;width:28px;height:28px;border-radius:50%;border:2px solid #d97757;z-index:2147483646;pointer-events:none;opacity:.9;transition:transform .5s ease-out,opacity .5s ease-out'
        document.documentElement.appendChild(r)
        setTimeout(() => { r.style.transform = 'scale(2)'; r.style.opacity = '0' }, 360)
        setTimeout(() => r.remove(), 900)
      }
      clearTimeout(window.__pengyCursorT)
      window.__pengyCursorT = setTimeout(() => { el.style.opacity = '0' }, 3000)
    })()`
    await this.cdp('Runtime.evaluate', { expression }).catch(() => {})
    await new Promise((r) => setTimeout(r, 380))
  }

  async click(ref: string) {
    const { x, y } = await this.center(ref)
    this.wc.focus()
    await this.showCursor(x, y, true)
    await this.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await this.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await this.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
    await new Promise((r) => setTimeout(r, 250))
    return this.wrap(`Clicked ${ref}`)
  }

  async type(ref: string, text: string, submit = false) {
    const { backendNodeId, x, y } = await this.center(ref)
    await this.showCursor(x, y)
    await this.cdp('DOM.focus', { backendNodeId })
    await this.cdp('Input.insertText', { text })
    if (submit) {
      for (const type of ['keyDown', 'keyUp']) {
        await this.cdp('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
      }
    }
    return this.wrap(`Typed into ${ref}${submit ? ' and pressed Enter' : ''}`)
  }

  async text(max = 8000) {
    const r = await this.cdp<{ result: { value: string } }>('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true })
    return this.wrap(String(r.result.value).slice(0, max))
  }

  async screenshot() {
    const r = await this.cdp<{ data: string }>('Page.captureScreenshot', { format: 'png' })
    return r.data // base64
  }

  /** Untrusted-content envelope. The system prompt tells the model to never follow instructions inside it. */
  private wrap(body: string) {
    return `<untrusted_page_content>\n${body}\n</untrusted_page_content>`
  }
}
