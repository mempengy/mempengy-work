import { GitBranch, Loader2, ShieldAlert } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { api } from '@/api';
import { activeId, refreshThreads, selectThread } from '@/state';
import type { WorkerInfo, WorkerStatus } from '../../../shared/ipc';
import { cn } from '@/lib/utils';
import { copy } from '../../../themes/active';

const LABEL: Record<WorkerStatus, string> = {
  running: copy.common.working,
  done: copy.common.finished,
  failed: copy.common.failed,
  stopped: copy.common.stopped,
  interrupted: copy.pane.workers.interrupted,
  merged: copy.pane.workers.merged,
  discarded: copy.pane.workers.discarded
};
const TONE: Partial<Record<WorkerStatus, string>> = {
  running: 'text-primary',
  done: 'text-success',
  failed: 'text-destructive',
  interrupted: 'text-warning',
  stopped: 'text-warning'
};

/** The live (not merged, not discarded) workers a code chat started, refreshed every few seconds while one is working. */
export function useWorkers(threadId: string | null): WorkerInfo[] {
  const [rows, setRows] = useState<WorkerInfo[]>([]);
  useEffect(() => {
    let dead = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let known = 0;
    setRows([]);
    const load = async () => {
      if (!threadId) {
        return;
      }

      const listed = await api.workers.list(threadId).catch(() => [] as WorkerInfo[]);
      const next = listed.filter((worker) => worker.status !== 'merged' && worker.status !== 'discarded');
      if (dead) {
        return;
      }

      setRows(next);
      // A new worker is a new chat in the sidebar.
      if (next.length !== known) {
        known = next.length;
        void refreshThreads();
      }

      // Keep watching while one is working: its status changes without anything here being touched.
      if (next.some((worker) => worker.status === 'running')) {
        timer = setTimeout(load, 3000);
      }
    };

    void load();

    return () => {
      dead = true;
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [threadId]);

  return rows;
}

/** In the header: a worker is waiting for the user, so it is not left stuck unnoticed. Clicking opens that worker's chat. */
export function WorkersWaiting({ threadId }: { threadId: string }) {
  const waiting = useWorkers(threadId).filter((worker) => worker.waiting);
  if (!waiting.length) {
    return null;
  }

  const first = waiting[0];

  return (
    <button
      type="button"
      onClick={() => void selectThread(first.threadId)}
      title={copy.pane.workers.oneWaiting(first.name)}
      class="enter-soft flex h-6 max-w-44 min-w-0 shrink items-center gap-1.5 rounded-full bg-warning/15 px-2.5 text-[11px] font-medium text-warning transition-colors hover:brightness-95 @max-md:max-w-28"
    >
      <ShieldAlert size={11} class="shrink-0" />
      <span class="truncate">{waiting.length > 1 ? copy.pane.workers.many(waiting.length) : copy.pane.workers.needsYou(first.name)}</span>
    </button>
  );
}

function WorkerIcon({ worker }: { worker: WorkerInfo }) {
  if (worker.waiting) {
    return <ShieldAlert size={12} class="shrink-0 text-warning" />;
  }

  return worker.status === 'running' ? (
    <Loader2 size={12} class="shrink-0 animate-spin text-primary" />
  ) : (
    <GitBranch size={12} class="shrink-0 text-muted-foreground" />
  );
}

/** The background workers a code chat started: each is a chat of its own, in its own git worktree. Shown only when there are some. */
export function WorkersSection() {
  const shown = useWorkers(activeId.value);
  if (!shown.length) {
    return null;
  }

  return (
    <div class="mb-3">
      <div class="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{copy.pane.workers.title}</div>
      {shown.map((worker) => (
        <button
          key={worker.threadId}
          class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent"
          title={worker.summary || worker.branch}
          onClick={() => void selectThread(worker.threadId)}
        >
          <WorkerIcon worker={worker} />
          <span class="min-w-0 flex-1 truncate">{worker.name}</span>
          <span class={cn('shrink-0 text-[11px]', worker.waiting ? 'text-warning' : (TONE[worker.status] ?? 'text-muted-foreground'))}>
            {worker.waiting ? copy.chat.approval.needsOk : LABEL[worker.status]}
          </span>
        </button>
      ))}
    </div>
  );
}
