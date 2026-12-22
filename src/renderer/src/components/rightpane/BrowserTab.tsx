import { ArrowLeft, ArrowRight, CircleStop, Globe, Lock, RotateCw, Hand, SquareDashedMousePointer, X } from 'lucide-preact'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { activeId, modelKey, notice, settings } from '@/state'
import { ipcErrorMessage } from '@/lib/errors'
import { seesImages } from '../../../../shared/vision'
import { useAnimatedPresence } from '../ui/motion'
import { Tip } from '../ui/tooltip'
import { AreaAsk, type Shot } from './AreaAsk'
import { dragging, overlays, resizeIntent } from '@/layout'
import { browserInfo, browserLabel, browserPreviews, navigateTab } from '@/browser'
import type { Tab } from '@/tabs'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { api } from '@/api'
import { createResizeFreeze, type Still } from './resize-freeze'
import { FakeBrowserPage } from '../../dev/FakeBrowserPage'

async function captureStill(tabId: string, size?: { width: number; height: number }) {
  const src = await api.browser.still(tabId, size)
  if (!src) return null
  const image = new Image()
  image.src = src
  await image.decode()
  return src
}

/** In Electron, the page is a native WebContentsView laid over this slot; we only report its bounds. */
function BrowserSlot({ tabId, visible, title }: { tabId: string; visible: boolean; title: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const preview = browserPreviews.value[tabId]
  const [still, setStill] = useState<Still | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !window.pengy) return
    const freeze = createResizeFreeze({
      capture: (size) => captureStill(tabId, size),
      bounds: (b) => api.browser.bounds(tabId, b),
      show: setStill,
      wait: (ms) => new Promise((r) => setTimeout(r, ms))
    })
    // Position changes (pane/sidebar animations) don't trigger ResizeObserver, so check per frame;
    // main is only messaged when something changed.
    let raf = 0
    const tick = () => {
      freeze.tick({ rect: el.getBoundingClientRect(), visible: visible && overlays.value === 0, dragging: dragging.value, intent: resizeIntent.value })
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => {
      cancelAnimationFrame(raf)
      freeze.dispose()
    }
  }, [visible, tabId])
  return (
    <div ref={ref} class="relative flex-1 overflow-hidden">
      {preview && <img src={`data:image/png;base64,${preview}`} class="absolute inset-0 size-full object-fill" />}
      {still && (
        <>
          {/* Kept at the size it was taken and cropped by the slot, so the page never looks stretched. */}
          <img src={still.src} alt="" class="absolute left-0 top-0 max-w-none" style={{ width: still.width, height: still.height }} />
          <div class={cn('absolute inset-0 flex flex-col items-center justify-center gap-2 bg-card/40 px-6 backdrop-blur-md transition-opacity duration-150 motion-reduce:transition-none', still.blurred ? 'opacity-100' : 'opacity-0')}>
            <Globe size={20} class="text-muted-foreground" />
            <span class="max-w-full truncate text-xs text-muted-foreground">{title}</span>
          </div>
        </>
      )}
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
  // Selecting an area: the screenshot being drawn on, else null.
  const [shot, setShot] = useState<Shot | null>(null)
  const wanted = useRef(0) // bumped to drop a screenshot that arrives after the user moved on
  const endSelect = useCallback(() => {
    wanted.current++
    setShot(null)
  }, [])
  useEffect(() => endSelect, [thread, tab.id, live, endSelect])
  // The overlay outlives `shot` while it animates out, and the native view waits for it.
  const overlay = useAnimatedPresence(!!shot)
  const lastShot = useRef<Shot | null>(null)
  if (shot) lastShot.current = shot
  const startSelect = async () => {
    const mine = ++wanted.current
    try {
      const png = await api.browser.screenshot(tab.id)
      if (!png) throw new Error('There is no page to capture yet.')
      const image = new Image()
      image.src = `data:image/png;base64,${png}`
      await image.decode()
      if (mine === wanted.current) setShot({ id: mine, image, url })
    } catch (e) {
      notice.value = ipcErrorMessage(e)
    }
  }
  const model = settings.value?.activeModel
  const vision = seesImages(model, settings.value?.models.find((m) => modelKey(m) === model)?.vision)
  const askLabel = !vision ? "This model can't read images" : shot ? 'Cancel selection' : 'Ask about an area of the page'
  const controlLabel = info?.controlled ? 'Hand back to the agent' : info?.busy ? 'Stop the agent using this tab' : 'Take over this tab'
  const go = (v: string) => {
    endSelect()
    setDraft(null)
    if (v.trim()) void navigateTab(tab.id, v.trim())
  }
  const nav = (a: 'back' | 'forward' | 'reload' | 'stop') => {
    endSelect()
    void api.browser.nav(tab.id, a)
  }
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
        <label class="mx-1 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-transparent bg-muted px-2.5 text-xs transition-colors focus-within:border-foreground/25 focus-within:bg-card dark:focus-within:border-highlight/20">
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
        <Tip label={askLabel} side="top">
          {/* aria-disabled rather than disabled, so the tooltip can still say why. */}
          <Button variant={shot ? 'default' : 'ghost'} size="icon" aria-label={askLabel} aria-pressed={!!shot} aria-disabled={!vision || !url} class="aria-disabled:opacity-50" onClick={() => (shot ? endSelect() : vision && url && void startSelect())}>
            <SquareDashedMousePointer size={14} />
          </Button>
        </Tip>
        <Tip label={controlLabel} side="top">
          <Button variant={info?.controlled ? 'default' : 'ghost'} size="icon" aria-label={controlLabel} aria-pressed={!!info?.controlled} onClick={() => void api.browser.control(tab.id, !info?.controlled)}>
            {!info?.controlled && info?.busy ? <CircleStop size={14} /> : <Hand size={14} />}
          </Button>
        </Tip>
      </div>
      <div class="relative flex min-h-0 flex-1 flex-col">
        {window.pengy ? <BrowserSlot tabId={tab.id} visible={live && !overlay.mounted} title={browserLabel({ url, title: info?.title ?? tab.title })} /> : <FakeBrowserPage />}
        {overlay.mounted && thread && <AreaAsk key={lastShot.current!.id} shot={lastShot.current!} threadId={thread} tabId={tab.id} presence={overlay} onClose={endSelect} />}
      </div>
    </div>
  )
}
