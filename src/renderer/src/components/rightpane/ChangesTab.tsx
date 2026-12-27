import { GitCommitHorizontal } from 'lucide-preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { api } from '@/api';

import { filesTick } from '@/agent';
import { changedCount, useGitState } from '../chat/GitBadge';
import type { FileChange } from '../../../../shared/ipc';
import { ChangeList, Delta, totalDelta } from './ChangeList';
import { copy } from '../../../../themes/active';
import { usePaneProject } from '@/pane-context';

/** Everything uncommitted in a code chat's project, against HEAD: a summary, then each file with its diff. */
export function ChangesTab({ threadId }: { threadId: string }) {
  const git = useGitState(threadId);
  const project = usePaneProject();
  const tick = filesTick.value;
  const [changes, setChanges] = useState<FileChange[] | null>(null);
  useEffect(() => {
    let dead = false;
    void api.git.changes(threadId).then(
      (next) => !dead && setChanges(next),
      () => !dead && setChanges([])
    );

    return () => void (dead = true);
  }, [threadId, tick]);
  const list = changes ?? [];
  // oxlint-disable-next-line react/exhaustive-deps -- `list` is derived from `changes` and the turn selection; recompute only when `changes` does
  const total = useMemo(() => totalDelta(list), [changes]);
  if (!git) {
    return <div class="flex h-full items-center justify-center px-8 text-center text-xs text-muted-foreground">{copy.pane.changes.notRepo}</div>;
  }

  // With added folders the branch and counts below are the main folder's; the list covers every folder.
  const several = !!project?.extraFolders.length;
  const count = changedCount(git);

  return (
    <div class="scroll-y h-full min-w-0 p-3">
      <div class="mb-2 flex min-w-0 items-center gap-2 px-1.5 text-[13px]">
        <GitCommitHorizontal size={14} class="shrink-0 text-muted-foreground" />
        <span class="min-w-0 flex-1 truncate">
          {several && copy.pane.changes.mainFolder}
          {count ? copy.pane.changes.changedOn(count) : copy.pane.changes.cleanOn}
          <span class="font-mono text-xs">{git.detached ? copy.pane.changes.detached : (git.branch ?? copy.pane.changes.thisBranch)}</span>
        </span>
        {list.length > 0 && <Delta {...total} />}
      </div>
      {count > 0 && (
        <div class="mb-2.5 truncate px-1.5 text-[11px] text-muted-foreground">{copy.pane.changes.counts(git.staged, git.unstaged, git.untracked)}</div>
      )}
      <ChangeList changes={list} openAll={list.length > 0 && list.length <= 3} tall empty={count ? copy.pane.changes.onlyBinary : copy.pane.changes.nothing} />
    </div>
  );
}
