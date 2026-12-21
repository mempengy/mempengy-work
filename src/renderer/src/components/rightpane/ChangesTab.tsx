import { GitCommitHorizontal } from 'lucide-preact'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { api } from '@/api'
import { activeProject } from '@/state'
import { filesTick } from '@/agent'
import { changedCount, useGitState } from '../chat/GitBadge'
import type { FileChange } from '../../../../shared/ipc'
import { ChangeList, Delta, totalDelta } from './ChangeList'

/** Everything uncommitted in a code chat's project, against HEAD: a summary, then each file with its diff. */
export function ChangesTab({ threadId }: { threadId: string }) {
  const git = useGitState(threadId)
  const tick = filesTick.value
  const [changes, setChanges] = useState<FileChange[] | null>(null)
  useEffect(() => {
    let dead = false
    void api.git.changes(threadId).then((c) => !dead && setChanges(c), () => !dead && setChanges([]))
    return () => void (dead = true)
  }, [threadId, tick])
  const list = changes ?? []
  const total = useMemo(() => totalDelta(list), [changes])
  if (!git) return <div class="flex h-full items-center justify-center px-8 text-center text-xs text-muted-foreground">This chat's folder is not a git repository, so there is nothing to compare against.</div>
  // With added folders the branch and counts below are the main folder's; the list covers every folder.
  const several = !!activeProject()?.extraFolders.length
  const n = changedCount(git)
  return (
    <div class="scroll-y h-full min-w-0 p-3">
      <div class="mb-2 flex min-w-0 items-center gap-2 px-1.5 text-[13px]">
        <GitCommitHorizontal size={14} class="shrink-0 text-muted-foreground" />
        <span class="min-w-0 flex-1 truncate">
          {several && 'Main folder: '}
          {n ? `${n} file${n === 1 ? '' : 's'} changed on ` : 'Clean on '}
          <span class="font-mono text-xs">{git.detached ? 'detached HEAD' : (git.branch ?? 'this branch')}</span>
        </span>
        {list.length > 0 && <Delta {...total} />}
      </div>
      {n > 0 && <div class="mb-2.5 truncate px-1.5 text-[11px] text-muted-foreground">{git.staged} staged · {git.unstaged} modified · {git.untracked} new</div>}
      <ChangeList changes={list} openAll={list.length > 0 && list.length <= 3} tall empty={n ? 'Only binary or very large files changed.' : 'Nothing to commit.'} />
    </div>
  )
}
