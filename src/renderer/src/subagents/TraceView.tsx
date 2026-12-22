import { AlertCircle, Check, Loader2, Square, Users } from 'lucide-preact'
import { useEffect, useRef } from 'preact/hooks'
import { stateOf, states } from '@/agent'
import { activeId } from '@/state'
import { emptyState, findTask } from '../../../shared/transcript'
import { Blocks } from '../components/chat/Blocks'
import { Calm } from '../components/chat/enter'
import { Markdown } from '../components/Markdown'
import { useStickToBottom } from '../components/ui/motion'
import { Badge } from '../components/ui/badge'

/** What a sub-agent did, drawn like the conversation but read-only: nothing here can be answered, approved or edited. */
export function TraceView({ callId }: { callId: string }) {
  const id = activeId.value
  const st = stateOf(id)
  const task = findTask(st, callId)
  const sub = st.subs?.[callId] ?? emptyState()
  const lastText = [...sub.blocks].reverse().find((b) => b.kind === 'text')
  const repeats = lastText?.kind === 'text' && lastText.text.trim() === (task?.kind === 'tool' ? task.output?.trim() : undefined)
  const running = task?.state === 'running' || task?.state === 'waiting'
  const stopped = task?.state === 'error' && st.status === 'stopped'
  const { ref, follow } = useStickToBottom<HTMLDivElement>()
  const loaded = id ? states.value[id] : undefined
  const calm = useRef<{ id: string | null; callId: string; seq: number | null }>({ id: null, callId: '', seq: null })
  if (calm.current.id !== id || calm.current.callId !== callId) calm.current = { id, callId, seq: null }
  if (calm.current.seq === null && loaded) calm.current.seq = loaded.subs?.[callId]?.seq ?? 0
  const calmSeq = running ? (calm.current.seq ?? 0) : Infinity
  useEffect(() => follow?.(), [sub.blocks, task?.state])

  if (!task)
    return (
      <div class="flex h-full flex-col items-center justify-center gap-1 px-8 text-center">
        <div class="text-sm font-medium">This task is no longer in the conversation</div>
        <div class="text-xs text-muted-foreground">Close this tab.</div>
      </div>
    )

  const kind = String(task.args.subagent_type ?? 'general-purpose')
  const status = running ? { label: 'Working', icon: <Loader2 size={12} class="animate-spin text-primary" /> } : stopped ? { label: 'Stopped', icon: <Square size={10} fill="currentColor" /> } : task.state === 'error' ? { label: 'Failed', icon: <AlertCircle size={12} class="text-danger" /> } : { label: 'Done', icon: <Check size={12} class="text-success" /> }
  return (
    <div class="flex h-full flex-col">
      <div class="shrink-0 border-b px-6 py-4">
        <div class="flex items-center gap-2 text-[13px]">
          <Users size={14} class="shrink-0 text-muted-foreground" />
          <span class="font-medium">Subagent</span>
          <Badge>{kind}</Badge>
          <span class="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            {status.icon} {status.label}
          </span>
        </div>
        {task.args.description != null && <p class="mt-2 max-h-28 select-text overflow-auto whitespace-pre-wrap text-[13px] text-muted-foreground">{String(task.args.description)}</p>}
      </div>
      <div ref={ref} class="scroll-y min-h-0 flex-1">
        <Calm.Provider value={calmSeq}>
          <div class="flex flex-col gap-4 px-6 py-5">
            {sub.blocks.length === 0 && !running && <div class="text-xs text-muted-foreground">No activity was recorded for this task.</div>}
            <Blocks st={sub} status={running ? 'running' : 'idle'} scrollRef={ref} />
            {!running && task.output && !repeats && (
              <div class="rounded-lg border bg-card p-4">
                <div class="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Reported back</div>
                <div class="select-text text-[13px]">
                  <Markdown text={task.output} />
                </div>
              </div>
            )}
          </div>
        </Calm.Provider>
      </div>
    </div>
  )
}
