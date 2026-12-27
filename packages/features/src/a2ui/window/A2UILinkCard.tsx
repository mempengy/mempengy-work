import { ArrowUpRight, LayoutGrid } from 'lucide-preact';

import { cn, openTab, setPane, useDocs, usePaneThreadId } from '@mempengy/feature-api/renderer';
import { cardClass } from '@mempengy/ui/components/ui/card';

import { copy as a2uiCopy } from '@mempengy/shared/features/a2ui/copy';

/** Clickable preview card for a `kind: 'a2ui'` artifact. */
export function A2UILinkCard({ a2uiId, title: fallbackTitle, className }: { a2uiId: number; title?: string; className?: string }) {
  const tid = usePaneThreadId();
  const docs = useDocs();
  const item = docs.find((candidate) => candidate.id === a2uiId && candidate.kind === 'a2ui');
  const title = item?.title || fallbackTitle || a2uiCopy.card.uiNumber(a2uiId || '?');
  const missing = !item && docs.length > 0;

  return (
    <button
      type="button"
      contentEditable={false}
      disabled={missing || !a2uiId}
      onClick={() => {
        if (tid && a2uiId && !missing) {
          openTab(tid, { kind: 'a2ui', id: a2uiId });
          setPane(tid, true);
        }
      }}
      class={cn(cardClass(!missing), 'my-2 flex w-full items-center gap-3 p-3.5 text-left', missing && 'cursor-default opacity-65', className)}
    >
      <div class="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
        <LayoutGrid size={18} />
      </div>
      <div class="min-w-0 flex-1">
        <div class="truncate text-sm font-medium text-foreground">{title}</div>
        <div class="text-[11px] text-muted-foreground">{missing ? a2uiCopy.card.visualMissing(a2uiId) : a2uiCopy.card.visualSummary(item?.version ?? 1)}</div>
      </div>
      {!missing && <ArrowUpRight size={15} class="shrink-0 text-muted-foreground" />}
    </button>
  );
}
