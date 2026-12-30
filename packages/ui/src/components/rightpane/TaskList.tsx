import { clearFinishedJobs } from '@/jobs';
import { elapsed } from '@/lib/format';
import type { JobInfo } from '@mempengy/shared/ipc';
import { Button } from '../ui/button';
import { TaskGroup, TaskListRow } from './task-list-parts';
import { JobIcon, statusText } from './job-parts';
import { groupJobs } from './job-groups';
import type { FeatureViews, Selection } from './task-selection';
import { copy } from '@mempengy/themes/active';

interface TaskListProps {
  threadId: string;
  jobs: JobInfo[];
  views: FeatureViews;
  selection: Selection | null;
  onSelect: (selection: Selection) => void;
}

/** Everything the chat runs in the background: commands, sub-agents and workers. */
export function TaskList({ threadId, jobs, views, selection, onSelect }: TaskListProps) {
  const { running, finished } = groupJobs(jobs);
  const row = (job: JobInfo) => (
    <TaskListRow
      key={job.id}
      icon={<JobIcon status={job.status} />}
      name={job.name}
      title={`${job.command}\n${statusText(job)}`}
      detail={job.status === 'running' && <span className="shrink-0 text-xs text-muted-foreground">{elapsed(job.startedAt, null)}</span>}
      isSelected={selection?.kind === 'job' && selection.id === job.id}
      onSelect={() => onSelect({ kind: 'job', id: job.id })}
    />
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
      {running.length > 0 && <TaskGroup title={copy.pane.jobs.running}>{running.map(row)}</TaskGroup>}
      {views.renderSections(selection?.kind === 'agent' ? selection.id : null, (id) => onSelect({ kind: 'agent', id }))}
      {finished.length > 0 && (
        <TaskGroup
          title={copy.pane.jobs.finished}
          action={
            <Button variant="ghost" size="xs" onClick={() => void clearFinishedJobs(threadId)}>
              {copy.pane.jobs.clear}
            </Button>
          }
        >
          {finished.map(row)}
        </TaskGroup>
      )}
    </div>
  );
}
