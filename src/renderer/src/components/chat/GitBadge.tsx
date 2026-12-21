import { ArrowDown, ArrowUp, GitBranch, GitFork } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import { api } from '@/api'
import { filesTick } from '@/agent'
import { setPane } from '@/layout'
import { openTab } from '@/tabs'
import type { GitState } from '../../../../shared/ipc'
import { Tip } from '../ui/tooltip'

/** The git state of a chat's project folder, refreshed when files change and when the window comes back into focus. */
export function useGitState(threadId: string | null): GitState | null {
  const [state, setState] = useState<GitState | null>(null)
  const tick = filesTick.value
  const [focus, setFocus] = useState(0)
  useEffect(() => {
    const on = () => setFocus((n) => n + 1)
    window.addEventListener('focus', on)
    return () => window.removeEventListener('focus', on)
  }, [])
  useEffect(() => {
    let dead = false
    if (!threadId) return setState(null)
    api.git.state(threadId).then((s) => !dead && setState(s), () => !dead && setState(null))
    return () => void (dead = true)
  }, [threadId, tick, focus])
  return state
}

export const changedCount = (s: GitState) => s.staged + s.unstaged + s.untracked

/** The branch a code chat is on, with how far it is from its upstream and how much is uncommitted. Opens the changes. */
export function GitBadge({ threadId }: { threadId: string }) {
  const s = useGitState(threadId)
  if (!s) return null
  const n = changedCount(s)
  const label = s.detached ? 'detached HEAD' : (s.branch ?? 'no branch')
  const detail = [s.worktree ? 'in a separate worktree' : '', s.upstream ? `tracking ${s.upstream}` : 'no upstream', s.ahead ? `${s.ahead} ahead` : '', s.behind ? `${s.behind} behind` : '', n ? `${s.staged} staged, ${s.unstaged} modified, ${s.untracked} untracked` : 'clean'].filter(Boolean).join(' · ')
  return (
    <Tip label={`${detail}. Show changes`}>
      <button
        type="button"
        aria-label={`Branch ${label}, ${n ? `${n} uncommitted` : 'clean'}`}
        onClick={() => {
          openTab(threadId, { kind: 'changes' })
          setPane(threadId, true)
        }}
        class="enter-soft flex h-6 max-w-56 min-w-0 shrink items-center gap-1.5 overflow-hidden rounded-full border border-border/60 bg-muted/80 px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        {s.worktree ? <GitFork size={11} class="shrink-0" aria-label="Worktree" /> : <GitBranch size={11} class="shrink-0" />}
        <span class="truncate font-mono @max-[500px]:hidden">{label}</span>
        {s.worktree && <span class="shrink-0 rounded-full bg-background/70 px-1.5 py-px text-[10px] @max-[720px]:hidden">worktree</span>}
        {s.ahead > 0 && <span class="flex shrink-0 items-center tabular-nums"><ArrowUp size={9} />{s.ahead}</span>}
        {s.behind > 0 && <span class="flex shrink-0 items-center tabular-nums"><ArrowDown size={9} />{s.behind}</span>}
        {n > 0 && (
          <span class="flex shrink-0 items-center gap-1 font-medium tabular-nums text-warning">
            <span class="size-1.5 rounded-full bg-warning" />
            {n}
          </span>
        )}
      </button>
    </Tip>
  )
}
