import { FileCode } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { shortPath } from '@/state';
import { setPane } from '@/layout';
import { openTab } from '@/tabs';
import type { Block } from '../../../../shared/transcript';
import { cn } from '@/lib/utils';
import { useEnter } from './enter';
import { copy } from '../../../../themes/active';
import { usePaneThreadId } from '@/pane-context';

const SHOWN = 3;
const num = (count: number) => count.toLocaleString('en-US');

/** A small bar of how much was added and removed: longer for a bigger change, split between green and red. */
function Bar({ additions, deletions }: { additions: number | null; deletions: number | null }) {
  const added = additions ?? 0;
  const deleted = deletions ?? 0;
  const total = added + deleted;
  if (!total) {
    return <span class="h-1.5 w-1.5 rounded-full bg-muted-foreground/40" />;
  }

  const width = Math.min(60, 6 + Math.log2(total + 1) * 6);

  return (
    <span class="flex h-1.5 overflow-hidden rounded-full" style={{ width: `${width}px` }}>
      {added > 0 && <span class="bg-success" style={{ width: `${(added / total) * 100}%` }} />}
      {deleted > 0 && <span class="bg-destructive" style={{ width: `${(deleted / total) * 100}%` }} />}
    </span>
  );
}

/** What a turn changed in the workspace. A file opens its diff in the right pane. */
export function ChangesCard({ b, threadId: given }: { b: Extract<Block, { kind: 'changes' }>; threadId?: string }) {
  const paneThreadId = usePaneThreadId();
  const threadId = given ?? paneThreadId ?? undefined;
  const [all, setAll] = useState(false);
  const files = all ? b.files : b.files.slice(0, SHOWN);
  const show = ({ path, start = b.start, end = b.end }: (typeof b.files)[number]) => {
    if (!threadId) {
      return;
    }

    openTab(threadId, { kind: 'diff', id: `${start}:${end}:${path}`, start, end, path });
    setPane(threadId, true);
  };

  return (
    <div class={cn(useEnter(b.id, 'enter-soft'), 'overflow-hidden rounded-lg border bg-card text-[13px] shadow-card')}>
      <div class="flex items-baseline gap-2.5 border-b px-4 py-2.5">
        <span class="font-medium">{copy.chat.changes.changed(b.files.length, b.truncated)}</span>
        <span class="font-mono text-xs text-success">+{num(b.additions)}</span>
        <span class="font-mono text-xs text-destructive">−{num(b.deletions)}</span>
        {b.files.length > SHOWN && (
          <button class="text-xs text-muted-foreground hover:text-foreground" onClick={() => setAll(!all)}>
            {all ? copy.chat.changes.hide : copy.chat.changes.view}
          </button>
        )}
      </div>
      <div class="py-1">
        {files.map((file) => (
          <div key={file.path}>
            <button
              class="flex w-full items-center gap-2.5 px-4 py-1.5 text-left transition-colors hover:bg-accent/60"
              title={file.path}
              onClick={() => show(file)}
            >
              <FileCode size={13} class="shrink-0 text-muted-foreground" />
              <span class="min-w-0 flex-1 truncate">{shortPath(file.path)}</span>
              <Bar additions={file.additions} deletions={file.deletions} />
            </button>
          </div>
        ))}
        {!all && b.files.length > SHOWN && (
          <button class="w-full px-4 py-1.5 text-left text-muted-foreground hover:text-foreground" onClick={() => setAll(true)}>
            {copy.chat.changes.showMore(b.files.length - SHOWN)}
          </button>
        )}
        {b.truncated && all && <div class="px-4 py-1.5 text-xs text-muted-foreground">{copy.chat.changes.partial}</div>}
      </div>
    </div>
  );
}
