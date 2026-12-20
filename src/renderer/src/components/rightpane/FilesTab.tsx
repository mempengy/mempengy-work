import { FileText, Files, Folder, ChevronRight } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import { activeId, activeProject, activeThread, baseName } from '@/state'
import { filesTick } from '@/agent'
import type { FileChange, FileNode } from '../../../../shared/ipc'
import { openTab } from '@/tabs'
import { PREVIEWABLE } from '../FilePreview'
import { cn } from '@/lib/utils'
import { api } from '@/api'
import { DiffView } from './DiffView'
import { ArtifactsSection } from './ArtifactsSection'
import { WorkersSection } from './WorkersSection'
import { changedCount, useGitState } from '../chat/GitBadge'

/** A list of changed files; picking one shows its diff under it. */
function ChangeList({ title, changes, empty }: { title: string; changes: FileChange[]; empty?: string }) {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <div class="mb-3">
      <div class="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</div>
      {changes.length === 0 && empty && <div class="px-2 py-1 text-xs text-muted-foreground">{empty}</div>}
      {changes.map((c) => (
        <div key={c.path}>
          <button class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent" onClick={() => setOpen(open === c.path ? null : c.path)}>
            <ChevronRight size={12} class={cn('text-muted-foreground transition-transform', open === c.path && 'rotate-90')} />
            <span class="flex-1 truncate">{c.path}</span>
            <span class={cn('font-mono text-[11px]', c.status === 'A' ? 'text-success' : c.status === 'D' ? 'text-destructive' : 'text-warning')}>{c.status}</span>
          </button>
          {open === c.path && <DiffView c={c} />}
        </div>
      ))}
    </div>
  )
}

export function FilesTab() {
  const [tree, setTree] = useState<FileNode[]>([])
  const [changes, setChanges] = useState<FileChange[]>([])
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
  }, [id, tick, proj?.id, proj?.folderPath, isCode])
  const badge = new Map([...changes, ...repo].map((c) => [c.path, c.status]))
  return (
    <div class="scroll-y h-full p-3">
      <ArtifactsSection />
      {isCode && <WorkersSection />}
      {isCode && git && <ChangeList title={`Uncommitted on ${git.detached ? 'detached HEAD' : (git.branch ?? 'this branch')}`} changes={repo} empty={changedCount(git) ? 'Only binary or very large files changed.' : 'Working tree clean.'} />}
      {changes.length > 0 && <ChangeList title="Changed in this chat" changes={changes} />}
      <div class="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{proj ? (baseName(proj.folderPath) ?? proj.name) : 'Chat files'}</div>
      {tree.length === 0 && (
        <div class="enter-soft flex flex-col items-center gap-1 px-6 py-12 text-center">
          <Files size={20} class="mb-1 text-muted-foreground/60" />
          <div class="text-[13px] font-medium">No files yet</div>
          <div class="text-xs text-muted-foreground">Files the agent creates or edits in this {proj ? 'project' : 'chat'} will show up here.</div>
        </div>
      )}
      <div class="space-y-0.5">
        {tree.map((f) => (
          <div
            key={f.path}
            class={cn('flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent', !f.dir && PREVIEWABLE.test(f.name) && 'cursor-pointer')}
            style={{ paddingLeft: `${8 + f.depth * 16}px` }}
            title={!f.dir && PREVIEWABLE.test(f.name) ? 'Preview' : undefined}
            onClick={() => !f.dir && PREVIEWABLE.test(f.name) && id && openTab(id, { kind: 'file', id: f.path })}
          >
            {f.dir ? <Folder size={14} class="text-primary" /> : <FileText size={14} class="text-muted-foreground" />}
            <span class="flex-1 truncate">{f.name}</span>
            {badge.has(f.path) && <span class={cn('font-mono text-[11px]', badge.get(f.path) === 'A' ? 'text-success' : 'text-warning')}>{badge.get(f.path)}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}
