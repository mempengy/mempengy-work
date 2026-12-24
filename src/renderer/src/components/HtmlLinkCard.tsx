import { ArrowUpRight, Monitor } from 'lucide-preact';

import { useDocs } from '@/docs';
import { setPane } from '@/layout';
import { openTab } from '@/tabs';
import { cn } from '@/lib/utils';
import { cardClass } from './ui/card';
import { copy } from '../../../themes/active';
import { usePaneThreadId } from '@/pane-context';

/** Clickable preview card for a `kind: 'html'` sandboxed visual mockup artifact. */
export function HtmlLinkCard({ htmlId, title: fallbackTitle, className }: { htmlId: number; title?: string; className?: string }) {
  const tid = usePaneThreadId();
  const docs = useDocs();
  const item = docs.find((candidate) => candidate.id === htmlId && candidate.kind === 'html');
  const title = item?.title || fallbackTitle || copy.editor.card.canvasNumber(htmlId || '?');
  const missing = !item && docs.length > 0;

  return (
    <button
      type="button"
      contentEditable={false}
      disabled={missing || !htmlId}
      onClick={() => {
        if (tid && htmlId && !missing) {
          openTab(tid, { kind: 'html', id: htmlId });
          setPane(tid, true);
        }
      }}
      class={cn(cardClass(!missing), 'my-2 flex w-full items-center gap-3 p-3.5 text-left', missing && 'cursor-default opacity-65', className)}
    >
      <div class="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
        <Monitor size={18} />
      </div>
      <div class="min-w-0 flex-1">
        <div class="truncate text-sm font-medium text-foreground">{title}</div>
        <div class="text-[11px] text-muted-foreground">
          {missing ? copy.editor.card.canvasMissing(htmlId) : copy.editor.card.canvasSummary(item?.version ?? 1)}
        </div>
      </div>
      {!missing && <ArrowUpRight size={15} class="shrink-0 text-muted-foreground" />}
    </button>
  );
}
