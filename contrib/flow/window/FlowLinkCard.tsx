import { useEffect, useState } from 'preact/hooks';
import { ArrowUpRight, Workflow } from 'lucide-preact';

import { useDocs } from '../../../src/renderer/src/docs';
import { setPane } from '../../../src/renderer/src/layout';
import { openTab } from '../../../src/renderer/src/tabs';
import { parseFlow, type FlowData } from '../../../src/shared/flow';
import { cn } from '../../../src/renderer/src/lib/utils';
import { cardClass } from '../../../src/renderer/src/components/ui/card';
import { api } from '../../../src/renderer/src/api';
import { copy } from '../../../src/themes/active';
import { usePaneThreadId } from '../../../src/renderer/src/pane-context';

function flowStatusLine(isMissing: boolean, flowId: number, flow: FlowData | null): string {
  if (isMissing) {
    return copy.editor.card.flowMissing(flowId);
  }

  return flow ? copy.editor.card.flowSummary(flow.nodes.length, flow.edges.length) : copy.editor.card.flowOpen;
}

interface FlowDataOptions {
  tid: string | null;
  flowId: number;
  isMissing: boolean;
  version: number | undefined;
}

/** The flow's nodes, read again when its version changes. */
function useFlowData({ tid, flowId, isMissing, version }: FlowDataOptions) {
  const [flowData, setFlowData] = useState<FlowData | null>(null);

  useEffect(() => {
    if (!tid || !flowId || isMissing) {
      setFlowData(null);

      return;
    }

    let dead = false;
    void api.artifacts
      .get(tid, flowId)
      .then((artifact) => {
        if (dead || !artifact || artifact.kind !== 'flow') {
          return;
        }

        try {
          setFlowData(parseFlow(artifact.markdown));
        } catch {
          setFlowData(null);
        }
      })
      .catch(() => {
        if (!dead) {
          setFlowData(null);
        }
      });

    return () => {
      dead = true;
    };
  }, [tid, flowId, isMissing, version]);

  return flowData;
}

/** The first few nodes of the flow, in a row. */
function FlowPreview({ flow }: { flow: FlowData | null }) {
  const previewNodes = flow?.nodes.slice(0, 4) ?? [];
  const extraCount = flow && flow.nodes.length > 4 ? flow.nodes.length - 4 : 0;

  if (previewNodes.length === 0) {
    return null;
  }

  return (
    <div class="flex flex-wrap items-center gap-1.5 rounded-md border bg-muted/30 px-2.5 py-2">
      {previewNodes.map((node, i) => (
        <div key={node.id} class="flex items-center gap-1.5">
          <span
            class={cn(
              'max-w-[140px] truncate rounded-md border bg-card px-2 py-0.5 text-[11px] font-medium text-foreground',
              node.type === 'input' && 'border-primary/50 bg-primary/5',
              node.type === 'output' && 'border-success/50 bg-success/5',
              node.type === 'decision' && 'border-warning/60 bg-warning/10'
            )}
          >
            {node.label}
          </span>
          {i < previewNodes.length - 1 && <span class="text-[11px] text-muted-foreground">→</span>}
        </div>
      ))}
      {extraCount > 0 && <span class="text-[11px] text-muted-foreground">{copy.editor.card.more(extraCount)}</span>}
    </div>
  );
}

/**
 * Clickable preview card for a `kind: 'flow'` artifact.
 * Reused in doc artifacts (BlockNote `flowLink` block) and in chat for automatic flow tool-result previews.
 */
export function FlowLinkCard({ flowId, title: fallbackTitle, className }: { flowId: number; title?: string; className?: string }) {
  const tid = usePaneThreadId();
  const docs = useDocs();
  const flow = docs.find((doc) => doc.id === flowId && doc.kind === 'flow');
  const title = flow?.title || fallbackTitle || copy.editor.card.flowNumber(flowId || '?');
  const missing = !flow && docs.length > 0;
  const flowData = useFlowData({ tid, flowId, isMissing: missing, version: flow?.version });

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
          <div class="text-[11px] text-muted-foreground">{flowStatusLine(missing, flowId, flowData)}</div>
        </div>
        {!missing && <ArrowUpRight size={15} class="shrink-0 text-muted-foreground" />}
      </div>
      <FlowPreview flow={flowData} />
    </button>
  );
}
