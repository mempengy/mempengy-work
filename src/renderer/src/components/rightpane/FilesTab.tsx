import { useVirtualizer } from '@tanstack/react-virtual'
import { FileText, Files, Folder } from 'lucide-preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { activeId, activeProject, activeThread, baseName } from '@/state'
import { filesTick } from '@/agent'
import type { FileChange, FileNode } from '../../../../shared/ipc'
import { openTab } from '@/tabs'
import { PREVIEWABLE } from '../FilePreview'
import { cn } from '@/lib/utils'
import { api } from '@/api'
import { ChangeList } from './ChangeList'
import { ArtifactsSection } from './ArtifactsSection'
import { changedCount, useGitState } from '../chat/GitBadge'

const VIRTUALIZE_THRESHOLD = 100
const FILE_ROW_HEIGHT = 34 // py-1.5 single line + 2px spacing

export function FilesTab() {
  const [tree, setTree] = useState<FileNode[]>([])
  const [changes, setChanges] = useState<FileChange[]>([])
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
    let dead = false
    void api.files.tree(id ?? undefined).then((t) => !dead && setTree(t))
    void (id ? api.files.changes(id) : Promise.resolve([])).then((c) => !dead && setChanges(c))
    void (id && isCode ? api.git.changes(id) : Promise.resolve([])).then((c) => !dead && setRepo(c), () => !dead && setRepo([]))
    return () => void (dead = true)
  }, [id, tick, proj?.id, proj?.folderPath, proj?.extraFolders.join('\n'), isCode])
  const badge = useMemo(() => new Map([...changes, ...repo].map((c) => [c.path, c.status])), [changes, repo])
  const virtualize = tree.length > VIRTUALIZE_THRESHOLD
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
    count: virtualize ? tree.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => FILE_ROW_HEIGHT,
    overscan: 10,
    scrollMargin
  })
  const renderRow = (f: FileNode) => (
    <div
      key={f.path}
      class={cn('flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent', !f.dir && PREVIEWABLE.test(f.name) && 'cursor-pointer')}
      style={{ paddingLeft: `${8 + f.depth * 16}px` }}
      title={!f.dir && PREVIEWABLE.test(f.name) ? 'Preview' : undefined}
      onClick={() => !f.dir && PREVIEWABLE.test(f.name) && id && openTab(id, { kind: 'file', id: f.path })}
    >
      {f.dir ? <Folder size={14} class="text-primary" /> : <FileText size={14} class="text-muted-foreground" />}
      <span class={cn('truncate', f.folder ? 'font-medium' : 'flex-1')} title={f.folder ? f.path : undefined}>{f.name}</span>
      {f.folder === 'main' && <span class="rounded-full border px-1.5 text-[10px] text-muted-foreground">Main</span>}
      {f.folder === 'missing' && <span class="text-[11px] text-warning">Can't find this folder</span>}
      {f.folder && <span class="flex-1" />}
      {badge.has(f.path) && <span class={cn('font-mono text-[11px]', badge.get(f.path) === 'A' ? 'text-success' : 'text-warning')}>{badge.get(f.path)}</span>}
    </div>
  )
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
            const f = tree[vRow.index]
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
          {tree.map(renderRow)}
        </div>
      )}
    </div>
  )
}
