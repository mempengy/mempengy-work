import { useEffect, useState } from 'react';

import { jobs, jobsOf, runningJobs } from '@/jobs';
import { TasksPanel } from './TasksPanel';
import { chatSlots, useFeatureTasks } from '../../chat-slots';
import { SubagentsSection } from '../../subagents/SubagentsSection';
import { TraceView } from '../../subagents/TraceView';
import type { FeatureViews } from './task-selection';
import { delegationsOf } from '@/background';
import { copy } from '@mempengy/themes/active';
import { usePaneThread, usePaneThreadId } from '@/pane-context';

const views = (hasFeatureTasks: boolean): FeatureViews => ({
  renderSections: (selectedId, onSelect) => (
    <>
      <SubagentsSection selectedId={selectedId} onSelect={onSelect} />
      {hasFeatureTasks && chatSlots.tasks && <chatSlots.tasks.Section />}
    </>
  ),
  renderAgent: (callId) => <TraceView callId={callId} />
});

export function JobsTab() {
  const id = usePaneThreadId();
  const list = jobsOf(id);
  const agents = delegationsOf(id);
  const featureTasks = useFeatureTasks(usePaneThread()?.mode === 'code' ? id : null);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!runningJobs(id)) {
      return;
    }

    const timer = setInterval(() => tick((count) => count + 1), 1000); // runtimes count up

    return () => clearInterval(timer);
    // oxlint-disable-next-line react/exhaustive-deps -- reading the signal here re-runs the effect when the job list changes
  }, [id, jobs.value]);

  if (!id || (!list.length && !agents.length && !featureTasks.total)) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 px-8 text-center">
        <div className="text-sm font-medium">{copy.pane.jobs.none}</div>
        <div className="text-xs text-muted-foreground">{copy.pane.jobs.noneDetail}</div>
      </div>
    );
  }

  return <TasksPanel key={id} threadId={id} jobs={list} agents={agents} featureRunning={featureTasks.running} views={views(featureTasks.total > 0)} />;
}
