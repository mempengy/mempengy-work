import { ArrowLeft, ArrowRight, Lock, RotateCw, Hand, X } from 'lucide-preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { activeId } from '@/state'
import { dragging, overlays } from '@/layout'
import { browserInfo, browserPreviews, navigateTab } from '@/browser'
import type { Tab } from '@/tabs'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { api } from '@/api'
import { roundedBounds, sameBounds, type Bounds } from '@/lib/format'
import { FakeBrowserPage } from '../../dev/FakeBrowserPage'

/** In Electron, the page is a native WebContentsView laid over this slot; we only report its bounds. */
function BrowserSlot({ tabId, visible }: { tabId: string; visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const preview = browserPreviews.value[tabId]
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !window.pengy) return
    // Position changes (pane/sidebar animations) don't trigger ResizeObserver, so poll per frame
    // and only message main when the rect actually changed.
    let last: Bounds | null | undefined // undefined until the first report, so a hidden slot still tells main once
    let raf = 0
    const tick = () => {
      const r = el.getBoundingClientRect()
      const shown = visible && !dragging.value && overlays.value === 0 && r.width > 0
      const b = shown ? roundedBounds(r) : null
      if (last === undefined || !sameBounds(b, last)) {
        last = b
        void api.browser.bounds(tabId, b)
      }
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => {
      cancelAnimationFrame(raf)
      void api.browser.bounds(tabId, null)
    }
  }, [visible, tabId])
  return (
    <div ref={ref} class={cn('relative m-3 flex-1 overflow-hidden', preview ? 'rounded-none' : 'rounded-lg')}>
      {preview && <img src={`data:image/png;base64,${preview}`} class="absolute inset-0 size-full object-fill" />}
    </div>
  )
}

/** One browser tab: address bar and navigation on top, the page below. The page is created on first show, from the saved address. */
export function Browser({ tab, live }: { tab: Extract<Tab, { kind: 'browser' }>; live: boolean }) {
  const thread = activeId.value
  const info = browserInfo.value[tab.id]
  const url = info?.url ?? tab.url ?? ''
  const [draft, setDraft] = useState<string | null>(null) // what the user is typing; null = show the page's address
  useEffect(() => {
    if (thread) void api.browser.open(thread, tab.id, tab.url).catch(() => {})
  }, [thread, tab.id])
  const go = (v: string) => {
    setDraft(null)
    if (v.trim()) void navigateTab(tab.id, v.trim())
  }
  const nav = (a: 'back' | 'forward' | 'reload' | 'stop') => void api.browser.nav(tab.id, a)
  return (
    <div class="flex h-full flex-col">
      <div class="flex items-center gap-1 border-b px-2 py-1.5">
        <Button variant="ghost" size="icon" disabled={!info?.canBack} onClick={() => nav('back')} title="Back">
          <ArrowLeft size={14} />
        </Button>
        <Button variant="ghost" size="icon" disabled={!info?.canForward} onClick={() => nav('forward')} title="Forward">
          <ArrowRight size={14} />
        </Button>
        <Button variant="ghost" size="icon" onClick={() => nav(info?.loading ? 'stop' : 'reload')} title={info?.loading ? 'Stop' : 'Reload'}>
          {info?.loading ? <X size={14} /> : <RotateCw size={13} />}
        </Button>
        <label class="mx-1 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-transparent bg-muted px-2.5 text-xs transition-colors focus-within:border-foreground/25 focus-within:bg-card dark:focus-within:border-white/20">
          <Lock size={11} class={cn('shrink-0', url.startsWith('https:') ? 'text-success' : 'text-muted-foreground')} />
          <input
            value={draft ?? url}
            placeholder="Search or enter address"
            spellcheck={false}
            class="min-w-0 flex-1 bg-transparent outline-none"
            onFocus={(e) => (e.target as HTMLInputElement).select()}
            onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
            onBlur={() => setDraft(null)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') go((e.target as HTMLInputElement).value)
              if (e.key === 'Escape') (setDraft(null), (e.target as HTMLInputElement).blur())
            }}
          />
        </label>
        <Button size="sm" variant={info?.controlled ? 'default' : 'outline'} onClick={() => void api.browser.control(tab.id, !info?.controlled)} title={info?.controlled ? 'Let the agent use this tab again' : info?.busy ? 'Stop the agent using this tab' : 'Use this tab yourself; the agent is paused on it'}>
          <Hand size={12} /> {info?.controlled ? 'Hand back' : info?.busy ? 'Stop' : 'Take over'}
        </Button>
      </div>
      {window.pengy ? <BrowserSlot tabId={tab.id} visible={live} /> : <FakeBrowserPage />}
    </div>
  )
}
