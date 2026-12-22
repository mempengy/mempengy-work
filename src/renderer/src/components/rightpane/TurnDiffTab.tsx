import { useEffect, useState } from 'preact/hooks';
import { api } from '@/api';
import type { FileChange } from '../../../../shared/ipc';
import { DiffView } from './DiffView';
import { copy } from '../../../../themes/active';

/** One file as a turn changed it, read from the two snapshots the turn saved. */
export function TurnDiffTab({ threadId, start, end, path, dark }: { dark: boolean; threadId: string | null; start: string; end: string; path: string }) {
  const [c, setC] = useState<FileChange | null | undefined>(undefined);
  useEffect(() => {
    let dead = false;
    if (!threadId) {
      return setC(null);
    }

    api.files.turnChange(threadId, start, end, path).then(
      (r) => !dead && setC(r),
      () => !dead && setC(null)
    );

    return () => void (dead = true);
  }, [threadId, start, end, path]);

  return (
    <div class="scroll-y h-full p-3">
      <div class="mb-2 flex items-baseline gap-2 px-2 text-[13px]">
        <span class="min-w-0 flex-1 truncate font-medium">{path}</span>
        {c && c.status !== 'M' && (
          <span class="font-mono text-[11px] text-muted-foreground">{c.status === 'A' ? copy.pane.diff.added : copy.pane.diff.deleted}</span>
        )}
      </div>
      {c === undefined ? null : c ? <DiffView c={c} dark={dark} tall /> : <p class="px-2 text-xs text-muted-foreground">{copy.pane.diff.none}</p>}
    </div>
  );
}
