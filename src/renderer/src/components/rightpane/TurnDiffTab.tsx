import { useEffect, useState } from 'preact/hooks';
import { api } from '@/api';
import type { FileChange } from '../../../../shared/ipc';
import { DiffView } from './DiffView';
import { copy } from '../../../../themes/active';

function diffOrNotice(change: FileChange | null, isDark: boolean) {
  return change ? <DiffView c={change} dark={isDark} tall /> : <p class="px-2 text-xs text-muted-foreground">{copy.pane.diff.none}</p>;
}

/** One file as a turn changed it, read from the two snapshots the turn saved. */
export function TurnDiffTab({ threadId, start, end, path, dark }: { dark: boolean; threadId: string | null; start: string; end: string; path: string }) {
  const [change, setChange] = useState<FileChange | null | undefined>(undefined);
  useEffect(() => {
    let dead = false;
    if (!threadId) {
      return setChange(null);
    }

    api.files.turnChange(threadId, start, end, path).then(
      (next) => !dead && setChange(next),
      () => !dead && setChange(null)
    );

    return () => void (dead = true);
  }, [threadId, start, end, path]);

  return (
    <div class="scroll-y h-full p-3">
      <div class="mb-2 flex items-baseline gap-2 px-2 text-[13px]">
        <span class="min-w-0 flex-1 truncate font-medium">{path}</span>
        {change && change.status !== 'M' && (
          <span class="font-mono text-[11px] text-muted-foreground">{change.status === 'A' ? copy.pane.diff.added : copy.pane.diff.deleted}</span>
        )}
      </div>
      {change !== undefined && diffOrNotice(change, dark)}
    </div>
  );
}
