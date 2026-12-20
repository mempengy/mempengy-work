import { FileText, Files, Globe, Plus, LayoutGrid, Monitor, MessageSquare, ListTodo, Undo2, Workflow } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { docList } from '@/docs'
import { overlays } from '@/layout'
import { api } from '@/api'
import { clearBrowserPreview, showBrowserPreview } from '@/browser'
import { runningJobs } from '@/jobs'
import { keyOf, layoutOf, openTab } from '@/tabs'
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu'
import { when } from '@/lib/format'
import { labelOf, officeMeta } from './tab-labels'
import { NEW_ITEMS, createArtifact } from './new-artifact'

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
  const allArtifacts = [...docList.value].sort((a, b) => b.updatedAt - a.updatedAt)
  const docs = allArtifacts.filter((d) => d.kind === 'doc')
  const flows = allArtifacts.filter((d) => d.kind === 'flow')
  const a2uis = allArtifacts.filter((d) => d.kind === 'a2ui')
  const htmls = allArtifacts.filter((d) => d.kind === 'html')
  const offices = allArtifacts.filter((d) => d.kind === 'office')
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon" class="no-drag shrink-0" title="Open a tab">
          <Plus size={14} />
        </Button>
      </MenuTrigger>
      <MenuContent align="end" class="w-72">
        <MenuLabel>New</MenuLabel>
        {NEW_ITEMS.map((n) => (
          <MenuItem key={n.what} onSelect={() => void createArtifact(id, n.what)}>
            <n.icon size={13} class="shrink-0 text-muted-foreground" />
            <span class="flex-1">{n.label}</span>
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuLabel>Documents</MenuLabel>
        {docs.length === 0 && <div class="px-2 py-1.5 text-xs text-muted-foreground">None yet. Ask Mempengy to write one.</div>}
        {docs.map((d) => (
          <MenuItem key={d.id} onSelect={() => openTab(id, { kind: 'doc', id: d.id })}>
            <FileText size={13} class="shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate">{d.title}</span>
            <span class="shrink-0 text-[11px] text-muted-foreground">{when(d.updatedAt)}</span>
          </MenuItem>
        ))}
        {flows.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Flows</MenuLabel>
            {flows.map((f) => (
              <MenuItem key={f.id} onSelect={() => openTab(id, { kind: 'flow', id: f.id })}>
                <Workflow size={13} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{f.title}</span>
                <span class="shrink-0 text-[11px] text-muted-foreground">{when(f.updatedAt)}</span>
              </MenuItem>
            ))}
          </>
        )}
        {a2uis.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Visual artifacts</MenuLabel>
            {a2uis.map((u) => (
              <MenuItem key={u.id} onSelect={() => openTab(id, { kind: 'a2ui', id: u.id })}>
                <LayoutGrid size={13} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{u.title}</span>
                <span class="shrink-0 text-[11px] text-muted-foreground">{when(u.updatedAt)}</span>
              </MenuItem>
            ))}
          </>
        )}
        {htmls.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Canvases</MenuLabel>
            {htmls.map((h) => (
              <MenuItem key={h.id} onSelect={() => openTab(id, { kind: 'html', id: h.id })}>
                <Monitor size={13} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{h.title}</span>
                <span class="shrink-0 text-[11px] text-muted-foreground">{when(h.updatedAt)}</span>
              </MenuItem>
            ))}
          </>
        )}
        {offices.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Office files</MenuLabel>
            {offices.map((o) => {
              const Icon = officeMeta(o.format).icon
              return (
                <MenuItem key={o.id} onSelect={() => openTab(id, { kind: 'office', id: o.id })}>
                  <Icon size={13} class="shrink-0 text-muted-foreground" />
                  <span class="min-w-0 flex-1 truncate">{o.title}</span>
                  <span class="shrink-0 text-[11px] text-muted-foreground">{when(o.updatedAt)}</span>
                </MenuItem>
              )
            })}
          </>
        )}
        <MenuSeparator />
        <MenuItem onSelect={() => openTab(id, { kind: 'browser', id: `b_${Math.random().toString(16).slice(2, 8)}` })}>
          <Globe size={13} />
          <span class="flex-1">New browser tab</span>
        </MenuItem>
        <MenuItem onSelect={() => openTab(id, { kind: 'files' })}>
          <Files size={13} />
          <span class="flex-1">Files</span>
        </MenuItem>
        <MenuItem onSelect={() => openTab(id, { kind: 'jobs' })}>
          <ListTodo size={13} />
          <span class="flex-1">Background tasks</span>
          {runningJobs(id) > 0 && <Badge variant="solid" shape="count">{runningJobs(id)}</Badge>}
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
