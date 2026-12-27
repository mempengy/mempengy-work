import { ChevronDown, ListTodo } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { viewedJobs } from '@/jobs';
import { isActive, type Delegation } from '@/background';
import { cn } from '@/lib/utils';
import type { JobInfo } from '../../../../shared/ipc';
import { Button } from '../ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { JobOutput } from './JobOutput';
import { TaskList } from './TaskList';
import { JobActions, JobIcon, statusText } from './job-parts';
import { hasUnseenFailure } from './job-groups';
import { useSelection, type FeatureViews } from './task-selection';
import { copy } from '../../../../themes/active';

/** Under this width there is no room for the list beside the log: the task's title opens it in a popover. */
const NARROW_WIDTH = 560;

/** Whether the panel is too narrow for the list to stand beside the log. */
function useIsNarrow() {
  const root = useRef<HTMLDivElement>(null);
  const [isNarrow, setNarrow] = useState(false);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < NARROW_WIDTH));
    observer.observe(root.current!);

    return () => observer.disconnect();
  }, []);

  return { root, isNarrow };
}

interface HeaderProps {
  job?: JobInfo;
  agent?: Delegation;
  isNarrow: boolean;
  isOpen: boolean;
  runningCount: number;
  hasFailure: boolean;
  list: ComponentChildren;
  onOpenChange: (isOpen: boolean) => void;
}

/** The shown task's icon and name. */
function TaskName({ job, agent }: Pick<HeaderProps, 'job' | 'agent'>) {
  return (
    <>
      {job && <JobIcon status={job.status} />}
      <span class="truncate">{job?.name ?? String(agent?.args.description ?? copy.pane.subagents.one)}</span>
    </>
  );
}

/** The line under the name: how long the job has run, or how it ended. */
function TaskStatus({ job }: { job?: JobInfo }) {
  if (!job) {
    return null;
  }

  return <span class={cn('block truncate text-[11px]', job.status === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>{statusText(job)}</span>;
}

/** In a narrow panel the title is the switcher: it opens the list of tasks in a popover. */
function TaskSwitcher({ job, agent, isOpen, runningCount, hasFailure, list, onOpenChange }: HeaderProps) {
  return (
    <Popover open={isOpen} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button class="block max-w-full text-left" aria-label={copy.pane.jobs.showList}>
          <span class="flex items-center gap-2 text-[13px] font-medium">
            <TaskName job={job} agent={agent} />
            <ChevronDown size={13} class="shrink-0 text-muted-foreground" />
            {runningCount > 1 && (
              <span class={cn('shrink-0 text-[11px] font-normal', hasFailure ? 'text-destructive' : 'text-muted-foreground')}>
                {copy.pane.jobs.runningCount(runningCount)}
              </span>
            )}
          </span>
          <TaskStatus job={job} />
        </button>
      </PopoverTrigger>
      <PopoverContent class="flex max-h-80 w-64 flex-col overflow-hidden p-0">{list}</PopoverContent>
    </Popover>
  );
}

/** The shown task's name and state, and what can be done to it. */
function TaskHeader(props: HeaderProps) {
  const { job, agent, isNarrow, isOpen, hasFailure, onOpenChange } = props;
  const toggleLabel = isOpen ? copy.pane.jobs.hideList : copy.pane.jobs.showList;

  return (
    <div class="flex shrink-0 items-center gap-1 border-b py-1.5 pr-2 pl-3">
      <div class="min-w-0 flex-1">
        {isNarrow ? (
          <TaskSwitcher {...props} />
        ) : (
          <>
            <div class="flex items-center gap-2 text-[13px] font-medium">
              <TaskName job={job} agent={agent} />
            </div>
            <TaskStatus job={job} />
          </>
        )}
      </div>
      {job && <JobActions job={job} />}
      {!isNarrow && (
        <Button
          variant="ghost"
          size="icon"
          class={cn(hasFailure && 'text-destructive')}
          title={toggleLabel}
          aria-label={toggleLabel}
          aria-expanded={isOpen}
          onClick={() => onOpenChange(!isOpen)}
        >
          <ListTodo size={13} />
        </Button>
      )}
    </div>
  );
}

interface TasksPanelProps {
  threadId: string;
  jobs: JobInfo[];
  agents: Delegation[];
  /** How many of the tasks a feature runs in the background are working. */
  featureRunning: number;
  views: FeatureViews;
}

/** One task at full height, with the list of all of them beside it or, when narrow, over it. */
export function TasksPanel({ threadId, jobs, agents, featureRunning, views }: TasksPanelProps) {
  const { root, isNarrow } = useIsNarrow();
  const [isListShown, setListShown] = useState(true); // beside the log, when there is room
  const [isPopoverOpen, setPopoverOpen] = useState(false);
  const isOpen = isNarrow ? isPopoverOpen : isListShown;
  // A popover left open would otherwise come back when the panel is narrowed again.
  useEffect(() => setPopoverOpen(false), [isNarrow]);
  const { selection, job, select } = useSelection(jobs, agents);
  const agent = selection?.kind === 'agent' ? agents.find((entry) => entry.callId === selection.id) : undefined;
  const runningCount = jobs.filter((entry) => entry.status === 'running').length + agents.filter(isActive).length + featureRunning;
  const list = (
    <TaskList
      threadId={threadId}
      jobs={jobs}
      views={views}
      selection={selection}
      onSelect={(next) => {
        select(next);
        setPopoverOpen(false);
      }}
    />
  );

  return (
    <div ref={root} class="flex h-full flex-col">
      {!selection ? (
        list // only workers: each is a chat of its own, so there is nothing to show beside the list
      ) : (
        <>
          <TaskHeader
            job={job}
            agent={agent}
            isNarrow={isNarrow}
            isOpen={isOpen}
            runningCount={runningCount}
            hasFailure={hasUnseenFailure(jobs, viewedJobs.value)}
            list={list}
            onOpenChange={isNarrow ? setPopoverOpen : setListShown}
          />
          <div class="flex min-h-0 flex-1 overflow-hidden">
            <div key={selection.id} class="enter-soft flex min-h-0 min-w-0 flex-1 flex-col">
              {job && <JobOutput id={job.id} command={job.command} running={job.status === 'running'} startAtError={job.status === 'failed'} />}
              {agent && views.renderAgent(agent.callId)}
            </div>
            {!isNarrow && (
              <div
                class={cn(
                  'flex shrink-0 flex-col overflow-hidden transition-[width,visibility] duration-200 motion-reduce:transition-none',
                  isListShown ? 'w-48 border-l' : 'invisible w-0'
                )}
              >
                <div class="flex min-h-0 w-48 flex-1 flex-col">{list}</div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
