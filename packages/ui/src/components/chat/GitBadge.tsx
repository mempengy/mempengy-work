import { ArrowDown, ArrowUp, GitBranch, GitFork } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/api';
import { filesTick } from '@/agent';
import { setPane } from '@/layout';
import { openTab } from '@/tabs';
import type { GitState } from '@mempengy/shared/ipc';
import { Tip } from '../ui/tooltip';
import { copy } from '@mempengy/themes/active';

/** What was last read for each chat, so that a view opened later has it in its first frame. */
const lastGitStates = new Map<string, GitState | null>();

/** The git state of a chat's project folder, refreshed when files change and when the window comes back into focus. */
export function useGitState(threadId: string | null): GitState | null {
  const [state, setState] = useState<GitState | null>(() => (threadId && lastGitStates.get(threadId)) || null);
  const tick = filesTick.value;
  const [focus, setFocus] = useState(0);
  useEffect(() => {
    const on = () => setFocus((count) => count + 1);
    window.addEventListener('focus', on);

    return () => window.removeEventListener('focus', on);
  }, []);
  useEffect(() => {
    let dead = false;
    if (!threadId) {
      return setState(null);
    }

    const keep = (next: GitState | null) => {
      if (!dead) {
        lastGitStates.set(threadId, next);
        setState(next);
      }
    };

    api.git.state(threadId).then(keep, () => keep(null));

    return () => void (dead = true);
  }, [threadId, tick, focus]);

  return state;
}

export const changedCount = (state: GitState) => state.staged + state.unstaged + state.untracked;

/** The branch a code chat is on, with how far it is from its upstream and how much is uncommitted. Opens the changes. */
export function GitBadge({ threadId }: { threadId: string }) {
  const state = useGitState(threadId);
  if (!state) {
    return null;
  }

  const count = changedCount(state);
  const label = state.detached ? copy.chat.git.detached : (state.branch ?? copy.chat.git.noBranch);
  const detail = [
    state.worktree ? copy.chat.git.separateWorktree : '',
    state.upstream ? copy.chat.git.tracking(state.upstream) : copy.chat.git.noUpstream,
    state.ahead ? copy.chat.git.ahead(state.ahead) : '',
    state.behind ? copy.chat.git.behind(state.behind) : '',
    count ? copy.chat.git.counts(state.staged, state.unstaged, state.untracked) : 'clean'
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Tip label={copy.chat.git.showChanges(detail)}>
      <button
        type="button"
        aria-label={copy.chat.git.branch(label, count)}
        onClick={() => {
          openTab(threadId, { kind: 'changes' });
          setPane(threadId, true);
        }}
        className="flex h-6 max-w-56 min-w-0 shrink items-center gap-1.5 overflow-hidden rounded-full border border-border/60 bg-muted/80 px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        {state.worktree ? <GitFork size={11} className="shrink-0" aria-label={copy.chat.git.worktreeTitle} /> : <GitBranch size={11} className="shrink-0" />}
        <span className="truncate font-mono @max-[500px]:hidden">{label}</span>
        {state.worktree && (
          <span className="shrink-0 rounded-full bg-background/70 px-1.5 py-px text-[10px] @max-[720px]:hidden">{copy.chat.git.worktree}</span>
        )}
        {state.ahead > 0 && (
          <span className="flex shrink-0 items-center tabular-nums">
            <ArrowUp size={9} />
            {state.ahead}
          </span>
        )}
        {state.behind > 0 && (
          <span className="flex shrink-0 items-center tabular-nums">
            <ArrowDown size={9} />
            {state.behind}
          </span>
        )}
        {count > 0 && (
          <span className="flex shrink-0 items-center gap-1 font-medium tabular-nums text-warning">
            <span className="size-1.5 rounded-full bg-warning" />
            {count}
          </span>
        )}
      </button>
    </Tip>
  );
}
