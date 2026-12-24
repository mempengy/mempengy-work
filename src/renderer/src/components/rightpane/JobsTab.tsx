import { useEffect, useState } from 'preact/hooks';

import { jobs, jobsOf, runningJobs } from '@/jobs';
import { TasksPanel } from './TasksPanel';
import { useWorkers, WorkersSection } from '../../workers/WorkersSection';
import { SubagentsSection } from '../../subagents/SubagentsSection';
import { TraceView } from '../../subagents/TraceView';
import type { FeatureViews } from './task-selection';
import { delegationsOf } from '@/background';
import { copy } from '../../../../themes/active';
import { usePaneThread, usePaneThreadId } from '@/pane-context';

const views = (hasWorkers: boolean): FeatureViews => ({
  renderSections: (selectedId, onSelect) => (
    <>
      <SubagentsSection selectedId={selectedId} onSelect={onSelect} />
      {hasWorkers && <WorkersSection />}
    </>
  ),
  renderAgent: (callId) => <TraceView callId={callId} />
});

export function JobsTab() {
  const id = usePaneThreadId();
  const list = jobsOf(id);
  const workers = useWorkers(id);
  const agents = delegationsOf(id);
  const shownWorkers = usePaneThread()?.mode === 'code' ? workers : [];
  const [, tick] = useState(0);
  useEffect(() => {
    if (!runningJobs(id)) {
      return;
    }

    const timer = setInterval(() => tick((count) => count + 1), 1000); // runtimes count up

    return () => clearInterval(timer);
    // oxlint-disable-next-line react/exhaustive-deps -- reading the signal here re-runs the effect when the job list changes
  }, [id, jobs.value]);

  if (!id || (!list.length && !agents.length && !shownWorkers.length)) {
    return (
      <div class="flex h-full flex-col items-center justify-center gap-1 px-8 text-center">
        <div class="text-sm font-medium">{copy.pane.jobs.none}</div>
        <div class="text-xs text-muted-foreground">{copy.pane.jobs.noneDetail}</div>
      </div>
    );
  }

  return <TasksPanel key={id} threadId={id} jobs={list} agents={agents} workers={shownWorkers} views={views(shownWorkers.length > 0)} />;
}
