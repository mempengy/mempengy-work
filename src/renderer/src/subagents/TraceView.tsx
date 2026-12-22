import { AlertCircle, Check, Loader2, Square, Users } from 'lucide-preact';
import { useRef } from 'preact/hooks';
import { stateOf, states } from '@/agent';
import { activeId } from '@/state';
import { emptyState, findTask } from '../../../shared/transcript';
import { Blocks } from '../components/chat/Blocks';
import { ReportCard, RunTrace } from '../components/chat/RunTrace';
import { Badge } from '../components/ui/badge';
import { copy } from '../../../themes/active';

/** What a sub-agent did, drawn like the conversation but read-only: nothing here can be answered, approved or edited. */
export function TraceView({ callId }: { callId: string }) {
  const id = activeId.value;
  const st = stateOf(id);
  const task = findTask(st, callId);
  const sub = st.subs?.[callId] ?? emptyState();
  const lastText = [...sub.blocks].reverse().find((b) => b.kind === 'text');
  const repeats = lastText?.kind === 'text' && lastText.text.trim() === (task?.kind === 'tool' ? task.output?.trim() : undefined);
  const running = task?.state === 'running' || task?.state === 'waiting';
  const stopped = task?.state === 'error' && st.status === 'stopped';
  const loaded = id ? states.value[id] : undefined;
  const calm = useRef<{ id: string | null; callId: string; seq: number | null }>({ id: null, callId: '', seq: null });
  if (calm.current.id !== id || calm.current.callId !== callId) {
    calm.current = { id, callId, seq: null };
  }

  if (calm.current.seq === null && loaded) {
    calm.current.seq = loaded.subs?.[callId]?.seq ?? 0;
  }

  const calmSeq = running ? (calm.current.seq ?? 0) : Infinity;

  if (!task) {
    return (
      <div class="flex h-full flex-col items-center justify-center gap-1 px-8 text-center">
        <div class="text-sm font-medium">{copy.pane.subagents.gone}</div>
        <div class="text-xs text-muted-foreground">{copy.common.closeThisTab}</div>
      </div>
    );
  }

  const kind = String(task.args.subagent_type ?? 'general-purpose');
  const status = running
    ? { label: copy.common.working, icon: <Loader2 size={12} class="animate-spin text-primary" /> }
    : stopped
      ? { label: copy.common.stopped, icon: <Square size={10} fill="currentColor" /> }
      : task.state === 'error'
        ? { label: copy.common.failed, icon: <AlertCircle size={12} class="text-danger" /> }
        : { label: copy.common.done, icon: <Check size={12} class="text-success" /> };
  const header = (
    <div class="shrink-0 border-b px-6 py-4">
      <div class="flex items-center gap-2 text-[13px]">
        <Users size={14} class="shrink-0 text-muted-foreground" />
        <span class="font-medium">{copy.pane.subagents.one}</span>
        <Badge>{kind}</Badge>
        <span class="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          {status.icon} {status.label}
        </span>
      </div>
      {task.args.description != null && (
        <p class="mt-2 max-h-28 select-text overflow-auto whitespace-pre-wrap text-[13px] text-muted-foreground">{String(task.args.description)}</p>
      )}
    </div>
  );

  return (
    <RunTrace header={header} calm={calmSeq} follow={[sub.blocks, task.state]} ready={!!loaded}>
      {(ref) => (
        <>
          {sub.blocks.length === 0 && !running && <div class="text-xs text-muted-foreground">{copy.pane.subagents.noActivity}</div>}
          <Blocks st={sub} status={running ? 'running' : 'idle'} scrollRef={ref} />
          {!running && task.output && !repeats && <ReportCard text={task.output} />}
        </>
      )}
    </RunTrace>
  );
}
