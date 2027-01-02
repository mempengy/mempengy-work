import { ChevronRight } from 'lucide-react';
import { useMemo, useState, Suspense, lazy } from 'react';
import type { FileChange } from '@mempengy/shared/ipc';
import { lineDelta } from '@mempengy/shared/line-diff';
import { cn } from '@/lib/utils';
import { shortPath } from '@/state';

// The diff viewer and its syntax highlighter are fetched when a change is first opened.
const DiffView = lazy(() => import('./DiffView').then((module) => ({ default: module.DiffView })));

function statusClass(status: FileChange['status']): string {
  if (status === 'A') {
    return 'text-success';
  }

  return status === 'D' ? 'text-destructive' : 'text-warning';
}

/** `+12 −3`, the lines a change adds and removes. */
export function Delta({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="shrink-0 font-mono text-[11px]">
      {added > 0 && <span className="text-success">+{added}</span>}
      {added > 0 && removed > 0 && ' '}
      {removed > 0 && <span className="text-destructive">−{removed}</span>}
    </span>
  );
}

export const totalDelta = (changes: FileChange[]) =>
  changes.reduce(
    (totals, change) => ((delta) => ({ added: totals.added + delta.added, removed: totals.removed + delta.removed }))(lineDelta(change.before, change.after)),
    { added: 0, removed: 0 }
  );

/** A list of changed files with their line counts; picking one shows its diff under it. */
export function ChangeList({
  title,
  changes,
  empty,
  openAll,
  tall
}: {
  title?: string;
  changes: FileChange[];
  empty?: string;
  openAll?: boolean;
  tall?: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const deltas = useMemo(() => changes.map((change) => lineDelta(change.before, change.after)), [changes]);

  return (
    <div className="mb-3">
      {title && <div className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</div>}
      {changes.length === 0 && empty && <div className="px-2 py-1 text-xs text-muted-foreground">{empty}</div>}
      {changes.map((change, i) => {
        const delta = deltas[i];
        const shown = openAll || open === change.path;

        return (
          <div key={change.path}>
            <button
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent"
              aria-expanded={shown}
              onClick={() => setOpen(open === change.path ? null : change.path)}
            >
              <ChevronRight size={12} className={cn('text-muted-foreground transition-transform', shown && 'rotate-90')} />
              <span className="flex-1 truncate" title={change.path}>
                {shortPath(change.path)}
              </span>
              <Delta {...delta} />
              <span className={cn('w-3 text-center font-mono text-[11px]', statusClass(change.status))}>{change.status}</span>
            </button>
            {shown && (
              <Suspense fallback={null}>
                <DiffView c={change} tall={tall} />
              </Suspense>
            )}
          </div>
        );
      })}
    </div>
  );
}
