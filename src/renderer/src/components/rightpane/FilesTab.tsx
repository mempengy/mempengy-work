import { useVirtualizer } from '@tanstack/react-virtual'
import { ChevronRight, Eye, FileText, Files, Folder, FolderOpen } from 'lucide-preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { activeId, activeProject, activeThread, baseName, notice } from '@/state'
import { filesTick } from '@/agent'
import type { FileChange, FileNode } from '../../../../shared/ipc'
import { openTab } from '@/tabs'
import { cn } from '@/lib/utils'
import { api } from '@/api'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu'
import { ChangeList } from './ChangeList'
import { ArtifactsSection } from './ArtifactsSection'
import { changedCount, useGitState } from '../chat/GitBadge'

const VIRTUALIZE_THRESHOLD = 100
const FILE_ROW_HEIGHT = 34 // py-1.5 single line + 2px spacing
const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function FilesTab() {
  const [tree, setTree] = useState<FileNode[]>([])
  const [changes, setChanges] = useState<FileChange[]>([])
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [menu, setMenu] = useState<{ node: FileNode; x: number; y: number } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [scrollMargin, setScrollMargin] = useState(0)
  const id = activeId.value
  const isCode = activeThread()?.mode === 'code'
  const git = useGitState(isCode ? id : null)
  const [repo, setRepo] = useState<FileChange[]>([])
  const tick = filesTick.value
  const proj = activeProject()
  useEffect(() => {
    setCollapsed(new Set())
    setMenu(null)
  }, [id])
  useEffect(() => {
    let dead = false
    void api.files.tree(id ?? undefined).then((t) => !dead && setTree(t))
    void (id ? api.files.changes(id) : Promise.resolve([])).then((c) => !dead && setChanges(c))
    void (id && isCode ? api.git.changes(id) : Promise.resolve([])).then((c) => !dead && setRepo(c), () => !dead && setRepo([]))
    return () => void (dead = true)
  }, [id, tick, proj?.id, proj?.folderPath, proj?.extraFolders.join('\n'), isCode])
  const toggleDir = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  const visibleTree = useMemo(() => {
    const out: FileNode[] = []
    let hideDepth: number | null = null
    for (const f of tree) {
      if (hideDepth !== null) {
        if (f.depth > hideDepth) continue
        hideDepth = null
      }
      out.push(f)
      if (f.dir && collapsed.has(f.path)) hideDepth = f.depth
    }
    return out
  }, [tree, collapsed])
  const badge = useMemo(() => new Map([...changes, ...repo].map((c) => [c.path, c.status])), [changes, repo])
  const virtualize = visibleTree.length > VIRTUALIZE_THRESHOLD
  useEffect(() => {
    if (!virtualize) return
    const sync = () => {
      if (listRef.current) setScrollMargin(listRef.current.offsetTop)
    }
    sync()
    const scroller = scrollRef.current
    if (!scroller) return
    const ro = new ResizeObserver(sync)
    ro.observe(scroller)
    return () => ro.disconnect()
  }, [virtualize, changes.length, repo.length, git])
  const virtualizer = useVirtualizer({
    count: virtualize ? visibleTree.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => FILE_ROW_HEIGHT,
    overscan: 10,
    scrollMargin
  })
  const reveal = (node: FileNode) => {
    if (!id) return
    void api.files.reveal(node.path, id).catch((e) => { notice.value = errText(e) })
  }
  const renderRow = (f: FileNode) => {
    const canToggle = f.dir && f.folder !== 'missing'
    const isOpen = canToggle && !collapsed.has(f.path)
    return (
      <div
        key={f.path}
        class={cn('flex select-none items-center gap-1.5 rounded-md px-2 py-1.5 hover:bg-accent', (canToggle || !f.dir) && 'cursor-pointer')}
        style={{ paddingLeft: `${8 + f.depth * 16}px` }}
        title={!f.dir ? 'Preview' : undefined}
        onClick={() => {
          if (f.dir) {
            if (canToggle) toggleDir(f.path)
          } else if (id) {
            openTab(id, { kind: 'file', id: f.path })
          }
        }}
        onContextMenu={(e) => {
          if (f.folder === 'missing') return
          e.preventDefault()
          e.stopPropagation()
          setMenu({ node: f, x: e.clientX, y: e.clientY })
        }}
      >
        {canToggle ? (
          <ChevronRight size={12} class={cn('shrink-0 text-muted-foreground transition-transform', isOpen && 'rotate-90')} />
        ) : (
          <span class="w-3 shrink-0" aria-hidden />
        )}
        {f.dir ? (isOpen ? <FolderOpen size={14} class="shrink-0 text-primary" /> : <Folder size={14} class="shrink-0 text-primary" />) : <FileText size={14} class="shrink-0 text-muted-foreground" />}
        <span class={cn('truncate', f.folder ? 'font-medium' : 'flex-1')} title={f.folder ? f.path : undefined}>{f.name}</span>
        {f.folder === 'main' && <span class="rounded-full border px-1.5 text-[10px] text-muted-foreground">Main</span>}
        {f.folder === 'missing' && <span class="text-[11px] text-warning">Can't find this folder</span>}
        {f.folder && <span class="flex-1" />}
        {badge.has(f.path) && <span class={cn('font-mono text-[11px]', badge.get(f.path) === 'A' ? 'text-success' : 'text-warning')}>{badge.get(f.path)}</span>}
      </div>
    )
  }
  return (
    <div ref={scrollRef} class="scroll-y h-full p-3">
      <ArtifactsSection />
      {isCode && git && <ChangeList title={`Uncommitted on ${git.detached ? 'detached HEAD' : (git.branch ?? 'this branch')}`} changes={repo} empty={changedCount(git) ? 'Only binary or very large files changed.' : 'Working tree clean.'} />}
      {changes.length > 0 && <ChangeList title="Changed in this chat" changes={changes} />}
      <div class="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{proj ? (proj.extraFolders.length ? 'Folders' : (baseName(proj.folderPath) ?? proj.name)) : 'Chat files'}</div>
      {tree.length === 0 && (
        <div class="enter-soft flex flex-col items-center gap-1 px-6 py-12 text-center">
          <Files size={20} class="mb-1 text-muted-foreground/60" />
          <div class="text-[13px] font-medium">No files yet</div>
          <div class="text-xs text-muted-foreground">Files the agent creates or edits in this {proj ? 'project' : 'chat'} will show up here.</div>
        </div>
      )}
      {virtualize ? (
        <div ref={listRef} class="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
          {virtualizer.getVirtualItems().map((vRow) => {
            const f = visibleTree[vRow.index]
            return (
              <div
                key={f.path}
                data-index={vRow.index}
                ref={virtualizer.measureElement}
                class="absolute inset-x-0 top-0"
                style={{ transform: `translateY(${vRow.start - scrollMargin}px)` }}
              >
                {renderRow(f)}
              </div>
            )
          })}
        </div>
      ) : (
        <div class="space-y-0.5">
          {visibleTree.map(renderRow)}
        </div>
      )}
      <Menu open={menu !== null} onOpenChange={(o) => !o && setMenu(null)}>
        <MenuTrigger asChild><span aria-hidden style={{ position: 'fixed', left: menu?.x ?? 0, top: menu?.y ?? 0, width: 1, height: 1, pointerEvents: 'none' }} /></MenuTrigger>
        <MenuContent class="min-w-44" side="bottom" onOpenAutoFocus={(e) => e.preventDefault()}>
          {menu && !menu.node.dir && (
            <MenuItem onSelect={() => id && openTab(id, { kind: 'file', id: menu.node.path })}>
              <Eye size={14} />Preview
            </MenuItem>
          )}
          <MenuItem onSelect={() => menu && reveal(menu.node)}>
            <FolderOpen size={14} />Show in Finder
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  )
}
