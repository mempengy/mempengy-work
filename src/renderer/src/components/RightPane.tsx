import { huddle, memberNames } from '@/huddle-state'
import { History, Download, MessageSquare, X } from 'lucide-preact'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { activeId, notice } from '@/state'
import { stateOf } from '@/agent'
import { clamp, dragging, HEADER_RIGHT_CLEARANCE, PANE, paneMaxW, overlayMode, paneOpen, paneW, vw } from '@/layout'
import { docList, useDocSync } from '@/docs'
import { runningBackground } from '@/background'
import { browserInfo, closeBrowserView } from '@/browser'
import { activateTab, closeTab, keyOf, layoutOf, reopenTab, type Tab } from '@/tabs'
import { ResizeHandle } from './ui/resize'
import { commentsOpen, openCount } from './Comments'
import { findTask } from '../../../shared/transcript'
import { downloadArtifact, historyOpen } from './ArtifactEditor'
import { downloadFlow, flowHistoryOpen } from './FlowEditor'
import { a2uiHistoryOpen, downloadA2UI } from './A2UIEditor'
import { downloadHtml, htmlHistoryOpen } from './HtmlPreview'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { assertNever } from '../../../shared/assert-never'
import { tabMeta, labelOf } from './rightpane/tab-labels'
import { EmptyState } from './rightpane/EmptyState'
import { OpenMenu } from './rightpane/OpenMenu'
import { renameArtifact } from './rightpane/rename-artifact'
import { TabBody } from './rightpane/TabBody'

const focusSelect = (el: HTMLInputElement | null) => { if (el) queueMicrotask(() => { el.focus(); el.select() }) }

export function RightPane({ open, dark }: { open: boolean; dark: boolean }) {
  // Whole pixels: the native browser view can't sit on a fraction, and rounding it would overlap the border.
  const w = Math.round(Math.min(paneW.value, paneMaxW()))
  useDocSync()
  const id = activeId.value
  const lay = layoutOf(id)
  const active = lay.open.find((t) => keyOf(t) === lay.active) ?? null
  const strip = useRef<HTMLDivElement>(null)
  const close = (t: Tab) => {
    if (!id) return
    closeTab(id, keyOf(t))
    if (t.kind === 'browser') closeBrowserView(t.id)
  }
  /** The tab whose title is being edited in place. Only artifacts can be renamed. */
  const [renaming, setRenaming] = useState<string | null>(null)
  const renamable = (t: Tab) => t.kind === 'doc' || t.kind === 'flow' || t.kind === 'a2ui' || t.kind === 'html' || t.kind === 'office'
  const [ind, setInd] = useState({ x: 0, w: 0, ready: false })
  const titleOf = labelOf
  const tabLabels = lay.open.map(titleOf).join('\0')
  // A dot on a background tab while the agent is actively using it.
  const blocks = stateOf(id).blocks
  const runningTools = useMemo(() => blocks.filter((b) => b.kind === 'tool' && b.state === 'running') as { name: string }[], [blocks])
  const toolRunning = (prefix: string) => runningTools.some((x) => x.name.startsWith(prefix))
  const busy = (t: Tab): boolean => {
    switch (t.kind) {
      case 'flow':
        return toolRunning('flow_')
      case 'a2ui':
        return toolRunning('a2ui_')
      case 'html':
        return toolRunning('html_')
      case 'office':
        return toolRunning('office_')
      case 'doc':
        return toolRunning('artifact_') || (stateOf(id).status === 'running' && (docList.value.find((d) => d.id === t.id)?.pending ?? 0) > 0)
      case 'browser':
        return !!browserInfo.value[t.id]?.busy
      case 'trace':
        return findTask(stateOf(id), t.id)?.state === 'running'
      case 'moderator':
        return stateOf(id).status === 'running'
      case 'experts':
        return false
      case 'jobs':
        return runningBackground(id) > 0
      case 'sideChat':
        // An expert's work log is lit while the expert is working, like the moderator's.
        if (t.id in memberNames.value) return huddle.value?.members.find((m) => m.threadId === t.id)?.status === 'running' || stateOf(t.id).status === 'running'
        return runningTools.some((x) => ['write_file', 'edit_file', 'read_file', 'delete'].includes(x.name))
      case 'files':
      case 'changes':
      case 'artifacts':
      case 'file':
      case 'diff':
      case 'sideChats':
        return runningTools.some((x) => ['write_file', 'edit_file', 'read_file', 'delete'].includes(x.name))
      default:
        return assertNever(t)
    }
  }

  useLayoutEffect(() => {
    const el = strip.current?.querySelector<HTMLElement>(`[data-key="${lay.active}"]`)
    if (el) {
      setInd({ x: el.offsetLeft, w: el.offsetWidth, ready: true })
      el.scrollIntoView?.({ inline: 'nearest', block: 'nearest', behavior: 'smooth' })
    } else setInd((i) => ({ ...i, w: 0 }))
  }, [lay.active, lay.open.length, tabLabels, docList.value, w])

  // Shift+Cmd+T brings back the last closed tab, like a browser.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 't' && id && paneOpen.value) {
        e.preventDefault()
        reopenTab(id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [id])

  return (
    <div
      class={cn('relative shrink-0 border-l bg-card', !open && 'pointer-events-none', overlayMode() && 'fixed inset-y-0 right-0 z-40', overlayMode() && open && 'shadow-popover', !dragging.value && 'transition-[width,opacity,border-color] duration-[400ms] ease-[var(--ease)]')}
      style={{ width: open ? w : 0, opacity: open ? 1 : 0, borderLeftWidth: open ? 1 : 0 }}
    >
      {open && <ResizeHandle edge="left" onDrag={(x) => (paneW.value = clamp(vw.value - x, PANE.min, paneMaxW()))} onReset={() => (paneW.value = PANE.def)} />}
      {/* Clip, not hidden: a hidden box can still be scrolled (by scrollIntoView or focus), sliding the native browser view over the border. */}
      <div class="h-full overflow-clip">
        {/* The border takes 1px of the pane's width. */}
        <div class="flex h-full flex-col" style={{ width: w - 1 }}>
          <div class={cn('flex h-12 shrink-0 items-center gap-1 border-b pl-3', open && 'drag')} style={{ paddingRight: HEADER_RIGHT_CLEARANCE }}>
            <div ref={strip} role="tablist" class="no-drag no-scrollbar relative flex min-w-0 items-center gap-1 overflow-x-auto">
              <div
                class={cn('absolute left-0 top-0 h-8 rounded-md bg-accent', ind.ready ? 'transition-[transform,width] duration-300 ease-[var(--ease)]' : '')}
                style={{ width: ind.w, transform: `translateX(${ind.x}px)` }}
              />
              {lay.open.map((t) => {
                const k = keyOf(t)
                const Icon = tabMeta(t).icon
                const on = k === lay.active
                return (
                  <div
                    key={k}
                    role="tab"
                    aria-selected={on}
                    data-key={k}
                    tabIndex={0}
                    title={titleOf(t)}
                    class={cn('enter-soft group relative z-10 flex h-8 min-w-0 shrink-0 cursor-default items-center gap-1.5 rounded-md pl-2.5 pr-1 text-[13px] transition-colors', on ? 'text-foreground' : 'text-muted-foreground hover:text-foreground', t.kind !== 'files' && t.kind !== 'jobs' && 'max-w-[190px]')}
                    onClick={() => id && activateTab(id, k)}
                    onDblClick={() => renamable(t) && setRenaming(k)}
                    onAuxClick={(e) => e.button === 1 && id && (e.preventDefault(), close(t))}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && id && activateTab(id, k)}
                  >
                    <Icon size={14} class="shrink-0" />
                    {renaming === k && renamable(t) ? (
                      <input
                        ref={focusSelect}
                        defaultValue={titleOf(t)}
                        maxLength={120}
                        aria-label="Rename"
                        class="h-6 w-36 min-w-0 rounded border border-foreground/30 bg-background px-1.5 text-[13px] text-foreground caret-primary outline-none dark:border-white/25"
                        onClick={(e) => e.stopPropagation()}
                        onDblClick={(e) => e.stopPropagation()}
                        onBlur={() => setRenaming(null)}
                        onKeyDown={(e) => {
                          e.stopPropagation()
                          if (e.key === 'Escape') setRenaming(null)
                          if (e.key === 'Enter') {
                            const title = (e.currentTarget as HTMLInputElement).value
                            setRenaming(null)
                            if (id) void renameArtifact(id, (t as { id: number }).id, title).then((err) => { if (err) notice.value = err })
                          }
                        }}
                      />
                    ) : (
                      <span class="truncate">{titleOf(t)}</span>
                    )}
                    <span class={cn('size-1.5 shrink-0 rounded-full bg-primary transition-all duration-300', busy(t) && (!on || t.kind === 'browser') ? 'scale-100 animate-pulse opacity-100' : 'w-0 scale-0 opacity-0')} />
                    <button
                      aria-label="Close tab"
                      class={cn('flex size-5 shrink-0 items-center justify-center rounded-md transition-opacity hover:bg-foreground/10', on ? 'opacity-70' : 'opacity-0 group-hover:opacity-70')}
                      onClick={(e) => {
                        e.stopPropagation()
                        close(t)
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )
              })}
            </div>
            {id && <OpenMenu id={id} browserTabId={active?.kind === 'browser' ? active.id : undefined} />}
            {active?.kind === 'office' && ['xlsx', 'pptx'].includes(docList.value.find((d) => d.id === active.id)?.format ?? '') && (
              <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
                <Button variant="ghost" size="icon" class="relative" title="Comments" aria-label="Comments" onClick={() => (commentsOpen.value = !commentsOpen.value)}>
                  <MessageSquare size={14} />
                  {openCount.value > 0 && <span class="absolute -right-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full bg-primary text-[9px] text-primary-foreground">{openCount.value}</span>}
                </Button>
              </div>
            )}
            {active?.kind === 'doc' && (
              <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
                <Button variant="ghost" size="icon" class="relative" title="Comments" aria-label="Comments" onClick={() => (commentsOpen.value = !commentsOpen.value)}>
                  <MessageSquare size={14} />
                  {openCount.value > 0 && <span class="absolute -right-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full bg-primary text-[9px] text-primary-foreground">{openCount.value}</span>}
                </Button>
                <Button variant="ghost" size="icon" title="Version history" aria-label="Version history" onClick={() => (historyOpen.value = !historyOpen.value)}>
                  <History size={14} />
                </Button>
                <Button variant="ghost" size="icon" title="Download as Markdown" aria-label="Download as Markdown" onClick={() => void downloadArtifact()}>
                  <Download size={14} />
                </Button>
              </div>
            )}
            {active?.kind === 'flow' && (
              <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
                <Button variant="ghost" size="icon" title="Version history" aria-label="Version history" onClick={() => (flowHistoryOpen.value = !flowHistoryOpen.value)}>
                  <History size={14} />
                </Button>
                <Button variant="ghost" size="icon" title="Download as JSON" aria-label="Download as JSON" onClick={() => void downloadFlow(active.id)}>
                  <Download size={14} />
                </Button>
              </div>
            )}
            {active?.kind === 'a2ui' && (
              <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
                <Button variant="ghost" size="icon" title="Version history" aria-label="Version history" onClick={() => (a2uiHistoryOpen.value = !a2uiHistoryOpen.value)}>
                  <History size={14} />
                </Button>
                <Button variant="ghost" size="icon" title="Download as JSON" aria-label="Download as JSON" onClick={() => void downloadA2UI(active.id)}>
                  <Download size={14} />
                </Button>
              </div>
            )}
            {active?.kind === 'html' && (
              <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
                <Button variant="ghost" size="icon" title="Version history" aria-label="Version history" onClick={() => (htmlHistoryOpen.value = !htmlHistoryOpen.value)}>
                  <History size={14} />
                </Button>
                <Button variant="ghost" size="icon" title="Download canvas" aria-label="Download canvas" onClick={() => void downloadHtml(active.id)}>
                  <Download size={14} />
                </Button>
              </div>
            )}
          </div>
          <div class="min-h-0 flex-1">
            {active && <TabBody tab={active} threadId={id} open={open} dark={dark} />}
            {!active && id && <EmptyState id={id} />}
          </div>
        </div>
      </div>
    </div>
  )
}
