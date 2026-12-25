import { ArrowUpRight, LayoutGrid } from 'lucide-preact';

import { useDocs } from '../../../src/renderer/src/docs';
import { setPane } from '../../../src/renderer/src/layout';
import { openTab } from '../../../src/renderer/src/tabs';
import { cn } from '../../../src/renderer/src/lib/utils';
import { cardClass } from '../../../src/renderer/src/components/ui/card';
import { copy } from '../../../src/themes/active';
import { usePaneThreadId } from '../../../src/renderer/src/pane-context';

/** Clickable preview card for a `kind: 'a2ui'` artifact. */
export function A2UILinkCard({ a2uiId, title: fallbackTitle, className }: { a2uiId: number; title?: string; className?: string }) {
  const tid = usePaneThreadId();
  const docs = useDocs();
  const item = docs.find((candidate) => candidate.id === a2uiId && candidate.kind === 'a2ui');
  const title = item?.title || fallbackTitle || copy.editor.card.uiNumber(a2uiId || '?');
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
        <div class="text-[11px] text-muted-foreground">
          {missing ? copy.editor.card.visualMissing(a2uiId) : copy.editor.card.visualSummary(item?.version ?? 1)}
        </div>
      </div>
      {!missing && <ArrowUpRight size={15} class="shrink-0 text-muted-foreground" />}
    </button>
  );
}
