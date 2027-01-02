import { ArrowUpRight, Monitor } from 'lucide-react';

import { cn, openTab, setPane, useDocs, usePaneThreadId } from '@mempengy/feature-api/renderer';
import { cardClass } from '@mempengy/ui/components/ui/card';

import { copy as htmlCopy } from '@mempengy/shared/features/html/copy';

/** Clickable preview card for a `kind: 'html'` sandboxed visual mockup artifact. */
export function HtmlLinkCard({ htmlId, title: fallbackTitle, className }: { htmlId: number; title?: string; className?: string }) {
  const tid = usePaneThreadId();
  const docs = useDocs();
  const item = docs.find((candidate) => candidate.id === htmlId && candidate.kind === 'html');
  const title = item?.title || fallbackTitle || htmlCopy.card.canvasNumber(htmlId || '?');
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
      className={cn(cardClass(!missing), 'my-2 flex w-full items-center gap-3 p-3.5 text-left', missing && 'cursor-default opacity-65', className)}
    >
      <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
        <Monitor size={18} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-foreground">{title}</div>
        <div className="text-[11px] text-muted-foreground">
          {missing ? htmlCopy.card.canvasMissing(htmlId) : htmlCopy.card.canvasSummary(item?.version ?? 1)}
        </div>
      </div>
      {!missing && <ArrowUpRight size={15} className="shrink-0 text-muted-foreground" />}
    </button>
  );
}
