import { Files, GitCompareArrows, Globe, Plus, LayoutGrid, MessageSquare, ListTodo, Undo2 } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { overlays } from '@/layout'
import { api } from '@/api'
import { clearBrowserPreview, showBrowserPreview } from '@/browser'
import { activeThread } from '@/state'
import { runningBackground } from '@/background'
import { keyOf, layoutOf, openTab } from '@/tabs'
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu'
import { labelOf } from './tab-labels'

const afterPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

/** The + menu: everything that exists (open or not) and what was closed recently. */
export function OpenMenu({ id, browserTabId }: { id: string; browserTabId?: string }) {
  const [open, setOpen] = useState(false)
  const pending = useRef(false)
  const previewTabId = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (!open) return
    return () => {
      overlays.value--
      if (previewTabId.current) clearBrowserPreview(previewTabId.current)
      previewTabId.current = undefined
    }
  }, [open])
  const onOpenChange = (next: boolean) => {
    if (!next) {
      setOpen(false)
      return
    }
    if (open || pending.current) return
    pending.current = true
    void (async () => {
      if (window.pengy && browserTabId) {
        const image = await api.browser.screenshot(browserTabId)
        if (!image) throw new Error('Could not capture browser preview')
        const preview = new Image()
        preview.src = `data:image/png;base64,${image}`
        await preview.decode()
        showBrowserPreview(browserTabId, image)
        previewTabId.current = browserTabId
        await nextFrame()
        await api.browser.bounds(browserTabId, null)
      }
      overlays.value++ // hide the native browser view before the HTML menu is rendered
      if (window.pengy && browserTabId) await afterPaint()
      pending.current = false
      setOpen(true)
    })().catch(() => {
      pending.current = false
      if (browserTabId) clearBrowserPreview(browserTabId)
      previewTabId.current = undefined
    })
  }
  const lay = layoutOf(id)
  const titleOf = labelOf
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon" class="no-drag shrink-0" title="Open a tab">
          <Plus size={14} />
        </Button>
      </MenuTrigger>
      <MenuContent align="end" class="w-72">
        <MenuItem onSelect={() => openTab(id, { kind: 'artifacts' })}>
          <LayoutGrid size={13} class="shrink-0 text-muted-foreground" />
          <span class="flex-1">Artifacts</span>
        </MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={() => openTab(id, { kind: 'browser', id: `b_${Math.random().toString(16).slice(2, 8)}` })}>
          <Globe size={13} />
          <span class="flex-1">New browser tab</span>
        </MenuItem>
        <MenuItem onSelect={() => openTab(id, { kind: 'files' })}>
          <Files size={13} />
          <span class="flex-1">Files</span>
        </MenuItem>
        {activeThread()?.mode === 'code' && (
          <MenuItem onSelect={() => openTab(id, { kind: 'changes' })}>
            <GitCompareArrows size={13} />
            <span class="flex-1">Changes</span>
          </MenuItem>
        )}
        <MenuItem onSelect={() => openTab(id, { kind: 'jobs' })}>
          <ListTodo size={13} />
          <span class="flex-1">Background tasks</span>
          {runningBackground(id) > 0 && <Badge variant="solid" shape="count">{runningBackground(id)}</Badge>}
        </MenuItem>
        <MenuItem onSelect={() => openTab(id, { kind: 'sideChats' })}>
          <MessageSquare size={13} />
          <span class="flex-1">Side chats</span>
        </MenuItem>
        {lay.closed.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Recently closed</MenuLabel>
            {lay.closed.slice(0, 5).map((t) => (
              <MenuItem key={keyOf(t)} onSelect={() => openTab(id, t)}>
                <Undo2 size={13} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{titleOf(t)}</span>
              </MenuItem>
            ))}
          </>
        )}
      </MenuContent>
    </Menu>
  )
}
