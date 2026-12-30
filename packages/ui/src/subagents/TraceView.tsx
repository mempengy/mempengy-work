import { AlertCircle, Check, Cpu, Loader2, Square, Users } from 'lucide-react';
import { useRef } from 'react';
import { loadedStateOf, stateOf } from '@/agent';
import { cn } from '@/lib/utils';
import { settings } from '@/state';
import { emptyState, findTask, type TState } from '@mempengy/shared/transcript';
import { modelLabel } from '@mempengy/shared/model-ref';
import { SubagentInput } from './SubagentInput';
import { Blocks } from '../components/chat/Blocks';
import { ContextMeter } from '../components/chat/composer-parts';
import { ReportCard, RunTrace } from '../components/chat/RunTrace';
import { Badge } from '../components/ui/badge';
import { copy } from '@mempengy/themes/active';
import { usePaneThreadId } from '@/pane-context';

/** How many blocks of a running trace were already there when it was opened: those do not animate in. */
function useCalmSeq(id: string | null, callId: string, running: boolean) {
  const loaded = loadedStateOf(id);
  const calm = useRef<{ id: string | null; callId: string; seq: number | null }>({ id: null, callId: '', seq: null });
  if (calm.current.id !== id || calm.current.callId !== callId) {
    calm.current = { id, callId, seq: null };
  }

  if (calm.current.seq === null && loaded) {
    calm.current.seq = loaded.subs?.[callId]?.seq ?? 0;
  }

  return { calmSeq: running ? (calm.current.seq ?? 0) : Infinity, isLoaded: !!loaded };
}

function statusOf(taskState: string, chatStatus: string, compacting?: boolean) {
  if (taskState === 'running' || taskState === 'waiting') {
    if (compacting) {
      return { label: copy.chat.status.summarizing, icon: <Loader2 size={12} className="animate-spin text-primary" /> };
    }

    return { label: copy.common.working, icon: <Loader2 size={12} className="animate-spin text-primary" /> };
  }

  if (taskState !== 'error') {
    return { label: copy.common.done, icon: <Check size={12} className="text-success" /> };
  }

  return chatStatus === 'stopped'
    ? { label: copy.common.stopped, icon: <Square size={10} fill="currentColor" /> }
    : { label: copy.common.failed, icon: <AlertCircle size={12} className="text-danger" /> };
}

/** Whether the sub-agent's last words are its report, so the report is not shown twice. */
function repeatsReport(sub: TState, output: string | undefined): boolean {
  const lastText = [...sub.blocks].reverse().find((block) => block.kind === 'text');

  // The report may go on, to tell the chat's agent what the user said to the sub-agent.
  return lastText?.kind === 'text' && !!lastText.text.trim() && !!output?.trim().startsWith(lastText.text.trim());
}

function TraceHeader({
  args,
  model,
  usage,
  checks,
  status
}: {
  args: Record<string, unknown>;
  model?: string;
  usage?: TState['usage'];
  checks?: TState['checks'];
  status: ReturnType<typeof statusOf>;
}) {
  return (
    <div className="shrink-0 border-b px-6 py-4">
      <div className="flex items-center gap-2 text-[13px]">
        <Users size={14} className="shrink-0 text-muted-foreground" />
        <span className="font-medium">{copy.pane.subagents.one}</span>
        <Badge>{String(args.subagent_type ?? 'general-purpose')}</Badge>
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          {usage && <ContextMeter used={usage.input} limit={usage.limit} owner={copy.chat.context.subagent} />}
          {status.icon} {status.label}
        </span>
      </div>
      {model && (
        <div className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground" title={model}>
          <Cpu size={12} className="shrink-0" aria-label={copy.pane.subagents.model} />
          <span className="truncate">{modelLabel(settings.value?.models ?? [], model)}</span>
        </div>
      )}
      {checks && (
        <p className={cn('mt-1.5 select-text whitespace-pre-wrap text-xs', checks.state === 'failed' ? 'text-danger' : 'text-muted-foreground')}>
          {copy.chat.subagent.checks[checks.state]}: {checks.summary}
        </p>
      )}
      {args.description != null && (
        <p className="mt-2 max-h-28 select-text overflow-auto whitespace-pre-wrap text-[13px] text-muted-foreground">{String(args.description)}</p>
      )}
    </div>
  );
}

/** What a sub-agent did, drawn like the conversation but with nothing to answer, approve or edit. While it works, it can be sent messages. */
export function TraceView({ callId }: { callId: string }) {
  const id = usePaneThreadId();
  const st = stateOf(id);
  const task = findTask(st, callId);
  const sub = st.subs?.[callId] ?? emptyState();
  const running = task?.state === 'running' || task?.state === 'waiting';
  const { calmSeq, isLoaded } = useCalmSeq(id, callId, running);

  if (!task) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 px-8 text-center">
        <div className="text-sm font-medium">{copy.pane.subagents.gone}</div>
        <div className="text-xs text-muted-foreground">{copy.common.closeThisTab}</div>
      </div>
    );
  }

  const header = (
    <TraceHeader args={task.args} model={sub.model} usage={sub.usage} checks={sub.checks} status={statusOf(task.state, st.status, sub.compacting)} />
  );
  const report = !running && task.output && !repeatsReport(sub, task.output) ? task.output : undefined;

  return (
    <RunTrace header={header} calm={calmSeq} ready={isLoaded} bottom={id && <SubagentInput key={callId} threadId={id} callId={callId} isWorking={running} />}>
      {(ref) => (
        <>
          {sub.blocks.length === 0 && !running && <div className="text-xs text-muted-foreground">{copy.pane.subagents.noActivity}</div>}
          <Blocks st={sub} status={running ? 'running' : 'idle'} scrollRef={ref} />
          {report && <ReportCard text={report} />}
        </>
      )}
    </RunTrace>
  );
}
