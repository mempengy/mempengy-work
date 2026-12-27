import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { markJobViewed, requestedJobId } from '@/jobs';
import { isActive, type Delegation } from '@/background';
import type { JobInfo } from '../../../../shared/ipc';
import { groupJobs } from './job-groups';

/** The task whose output or activity the panel shows. */
export interface Selection {
  kind: 'job' | 'agent';
  id: string;
}

/** What the features that run things in the background draw: their groups in the list, and a sub-agent's activity. */
export interface FeatureViews {
  renderSections: (selectedAgentId: string | null, onSelectAgent: (callId: string) => void) => ComponentChildren;
  renderAgent: (callId: string) => ComponentChildren;
}

/** What to show before the user picks: something running, else the job that ended last, else the latest sub-agent. */
function defaultSelection(jobs: JobInfo[], agents: Delegation[]): Selection | null {
  const { running, finished } = groupJobs(jobs);
  const agent = agents.find(isActive) ?? (finished.length ? undefined : agents[0]);
  const job = running[0] ?? (agent ? undefined : finished[0]);
  if (job) {
    return { kind: 'job', id: job.id };
  }

  return agent ? { kind: 'agent', id: agent.callId } : null;
}

/** The shown task. Once there is one it stays, so a task that starts later does not take the view from the reader. */
export function useSelection(jobs: JobInfo[], agents: Delegation[]) {
  const [chosen, setChosen] = useState<Selection | null>(null);
  const isThere = !!chosen && (chosen.kind === 'job' ? jobs.some((job) => job.id === chosen.id) : agents.some((agent) => agent.callId === chosen.id));
  const selection = isThere ? chosen : defaultSelection(jobs, agents);
  const job = selection?.kind === 'job' ? jobs.find((entry) => entry.id === selection.id) : undefined;

  useEffect(() => {
    if (!isThere && selection) {
      setChosen(selection);
    }
    // oxlint-disable-next-line react/exhaustive-deps -- the selection is rebuilt each render: its id says whether it changed
  }, [isThere, selection?.id]);

  // Asked for from outside the tab, as by the line above the message box.
  // It comes after the default above, so that on a newly opened tab the request is what stays.
  // Only the panel of the job's own chat takes it: another split pane may have its panel open too.
  const requested = requestedJobId.value;
  const isRequestedHere = !!requested && jobs.some((entry) => entry.id === requested);
  useEffect(() => {
    if (requested && isRequestedHere) {
      setChosen({ kind: 'job', id: requested });
      requestedJobId.value = null;
    }
  }, [requested, isRequestedHere]);

  // A failure that is on screen is no longer news.
  useEffect(() => {
    if (job?.status === 'failed') {
      markJobViewed(job.id);
    }
  }, [job?.id, job?.status]);

  return { selection, job, select: setChosen };
}
