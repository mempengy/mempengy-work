// What is running in the container, and the saving of what it changed.
import type { StatusReport } from './connection';
import type { AgentHost } from './host';

export function watchActivity(host: AgentHost) {
  const runningChats = () => host.threads.cachedIds().filter((id) => ['running', 'approval'].includes(host.sessions.statusOf(id) ?? ''));
  const runningJobs = () => {
    const jobs = host.threads.cachedIds().flatMap((id) => host.jobs.list(id));

    return jobs.filter((job) => job.status === 'running').length;
  };

  /** Saves what changed. Returns what could not be saved, in words for the person. */
  let saving: Promise<string[]> = Promise.resolve([]);
  const save = (signal?: AbortSignal) => {
    saving = saving.then(async () => {
      try {
        const failures = await host.keeper.saveAll(signal);
        await host.archives.sendSkillChanges();

        return failures;
      } catch (error) {
        return [(error as Error).message];
      }
    });

    return saving;
  };

  const saveAfterRun = async (chatId: string) => {
    const project = await host.projects.projectOf(chatId);
    if (project) {
      host.keeper.markUnsaved(project.id);
    }

    for (const failure of await save()) {
      host.sessions.emit(chatId, { type: 'workspace_status', phase: 'failed', detail: failure, at: Date.now() });
    }
  };

  host.bus.on('turnEnded', ({ threadId }) => void saveAfterRun(threadId).catch((error: unknown) => console.warn('[container] Saving failed:', error)));

  return {
    runningChats,
    save,
    /** Whether ending now would cut something off. A run that waits for an answer is saved and does not. */
    isBusy: () =>
      host.runs.runs.hasPendingWork() ||
      host.threads.cachedIds().some((id) => host.sessions.statusOf(id) === 'running') ||
      runningJobs() > 0 ||
      host.features.isBusy(),
    status: (): StatusReport => ({
      runningChats: runningChats(),
      runningJobs: runningJobs(),
      waitingTimers: host.features.isBusy() ? 1 : 0,
      unsavedProjects: host.keeper.unsavedProjects
    })
  };
}

export type Activity = ReturnType<typeof watchActivity>;
