import { signal } from '@preact/signals'
import { activeId, invoke, notice } from './state'
import { paneOpen } from './layout'
import { activateTab, closeTab, layoutOf, openTab, patchBrowser } from './tabs'
import type { BrowserEvent, BrowserTabInfo } from '../../shared/ipc'

/** Live state (address, title, loading, history) of each browser tab, pushed from main. */
export const browserInfo = signal<Record<string, BrowserTabInfo>>({})

/** A browser tab's label: its title, else its site, else "New tab". */
export function browserLabel(t: { url?: string; title?: string }) {
  if (t.title) return t.title
  try {
    return t.url ? new URL(t.url).host : 'New tab'
  } catch {
    return 'New tab'
  }
}

export function onBrowserEvent(e: BrowserEvent) {
  if (e.type === 'closed') {
    const { [e.id]: _gone, ...rest } = browserInfo.value
    browserInfo.value = rest
    closeTab(e.threadId, `browser:${e.id}`)
    return
  }
  browserInfo.value = { ...browserInfo.value, [e.id]: e }
  const isOpen = layoutOf(e.threadId).open.some((t) => t.k === 'browser' && t.id === e.id)
  const tab = { k: 'browser' as const, id: e.id, url: e.url || undefined, title: e.title || undefined }
  if (e.type === 'opened' && e.byAgent && !isOpen) {
    // The agent works in the background: the tab joins the strip but does not take focus or open the pane.
    openTab(e.threadId, tab, false)
  }
  if (e.type === 'show') {
    // An explicit request to show the user something: focus the tab and open the pane.
    openTab(e.threadId, tab)
    activateTab(e.threadId, `browser:${e.id}`)
    if (e.threadId === activeId.value) paneOpen.value = true
  }
  if (e.type === 'hide' && e.threadId === activeId.value && layoutOf(e.threadId).active === `browser:${e.id}`) paneOpen.value = false
  patchBrowser(e.threadId, e.id, { url: e.url || undefined, title: e.title || undefined })
}

/** Close a browser tab and free its page. Its address stays in the layout so it can be reopened. */
export function closeBrowserView(id: string) {
  void invoke('browser:close', id)
  const { [id]: _gone, ...rest } = browserInfo.value
  browserInfo.value = rest
}

export async function navigateTab(id: string, url: string) {
  try {
    await invoke('browser:navigate', id, url)
  } catch (e: any) {
    notice.value = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  }
}
