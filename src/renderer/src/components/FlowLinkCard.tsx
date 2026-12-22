import { useEffect, useState } from 'preact/hooks';
import { ArrowUpRight, Workflow } from 'lucide-preact';
import { activeId } from '@/state';
import { docList } from '@/docs';
import { setPane } from '@/layout';
import { openTab } from '@/tabs';
import { parseFlow, type FlowData } from '../../../shared/flow';
import { cn } from '@/lib/utils';
import { cardClass } from './ui/card';
import { api } from '@/api';
import { copy } from '../../../themes/active';

/**
 * Clickable preview card for a `kind: 'flow'` artifact.
 * Reused in doc artifacts (BlockNote `flowLink` block) and in chat for automatic flow tool-result previews.
 */
export function FlowLinkCard({ flowId, title: fallbackTitle, className }: { flowId: number; title?: string; className?: string }) {
  const tid = activeId.value;
  const flow = docList.value.find((d) => d.id === flowId && d.kind === 'flow');
  const title = flow?.title || fallbackTitle || copy.editor.card.flowNumber(flowId || '?');
  const missing = !flow && docList.value.length > 0;
  const [data, setData] = useState<FlowData | null>(null);

  useEffect(() => {
    if (!tid || !flowId || missing) {
      setData(null);

      return;
    }

    let dead = false;
    void api.artifacts
      .get(tid, flowId)
      .then((a) => {
        if (dead || !a || a.kind !== 'flow') {
          return;
        }

        try {
          setData(parseFlow(a.markdown));
        } catch {
          setData(null);
        }
      })
      .catch(() => {
        if (!dead) {
          setData(null);
        }
      });

    return () => {
      dead = true;
    };
  }, [tid, flowId, missing, flow?.version]);

  const previewNodes = data?.nodes.slice(0, 4) ?? [];
  const extraCount = data && data.nodes.length > 4 ? data.nodes.length - 4 : 0;

  return (
    <button
      type="button"
      contentEditable={false}
      disabled={missing || !flowId}
      onClick={() => {
        if (tid && flowId && !missing) {
          openTab(tid, { kind: 'flow', id: flowId });
          setPane(tid, true);
        }
      }}
      class={cn(cardClass(!missing), 'my-2 flex w-full flex-col gap-2.5 p-3.5 text-left', missing && 'cursor-default opacity-65', className)}
    >
      <div class="flex items-center gap-3">
        <div class="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
          <Workflow size={18} />
        </div>
        <div class="min-w-0 flex-1">
          <div class="truncate text-sm font-medium text-foreground">{title}</div>
          <div class="text-[11px] text-muted-foreground">
            {missing
              ? copy.editor.card.flowMissing(flowId)
              : data
                ? copy.editor.card.flowSummary(data.nodes.length, data.edges.length)
                : copy.editor.card.flowOpen}
          </div>
        </div>
        {!missing && <ArrowUpRight size={15} class="shrink-0 text-muted-foreground" />}
      </div>
      {previewNodes.length > 0 && (
        <div class="flex flex-wrap items-center gap-1.5 rounded-md border bg-muted/30 px-2.5 py-2">
          {previewNodes.map((n, i) => (
            <div key={n.id} class="flex items-center gap-1.5">
              <span
                class={cn(
                  'max-w-[140px] truncate rounded-md border bg-card px-2 py-0.5 text-[11px] font-medium text-foreground',
                  n.type === 'input' && 'border-primary/50 bg-primary/5',
                  n.type === 'output' && 'border-success/50 bg-success/5',
                  n.type === 'decision' && 'border-warning/60 bg-warning/10'
                )}
              >
                {n.label}
              </span>
              {i < previewNodes.length - 1 && <span class="text-[11px] text-muted-foreground">→</span>}
            </div>
          ))}
          {extraCount > 0 && <span class="text-[11px] text-muted-foreground">{copy.editor.card.more(extraCount)}</span>}
        </div>
      )}
    </button>
  );
}
