// What is running in the container, and the saving of what it changed.
import type { StatusReport } from './connection';
import type { AgentHost } from './host';

const UNKEPT_NOTE =
  'Files in this chat’s folder are not kept when your computer stops, because it is not a git repository. Files in its outputs folder are kept.';

/** A save that failed is tried again after this long, then after twice as long, up to the longest. */
const FIRST_RETRY_MS = 5000;
const MAX_RETRY_MS = 5 * 60_000;

/**
 * Saves after each run that changed something, and again for as long as something could not be saved. What fails is told in the chat
 * that ran, once, and so is its being saved after all.
 */
function createSaving(host: AgentHost, firstRetryMs: number) {
  let queue: Promise<string[]> = Promise.resolve([]);
  /** Saves what changed. Returns what could not be saved, in words for the person. */
  const save = (signal?: AbortSignal) => {
    queue = queue.then(async () => {
      try {
        const failures = await host.keeper.saveAll(signal);
        await host.archives.sendChanges();

        return [...failures, ...(await host.outbox.send())];
      } catch (error) {
        return [(error as Error).message];
      }
    });

    return queue;
  };

  /** What each chat was told and still stands. */
  const told = new Map<string, Set<string>>();
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let isClosed = false;
  /** The chats already told that their folder is not kept. */
  const warned = new Set<string>();

  const say = (chatId: string, message: string) => host.sessions.emit(chatId, { type: 'notice', message });

  const report = (failures: string[]) => {
    const isAllSaved = !host.keeper.unsavedProjects.length && host.outbox.isEmpty;
    for (const [chatId, messages] of told) {
      for (const message of failures.filter((failure) => !messages.has(failure))) {
        messages.add(message);
        say(chatId, message);
      }

      if (isAllSaved && !failures.length) {
        told.delete(chatId);
        if (messages.size) {
          say(chatId, 'Your work is saved now.');
        }
      }
    }

    if (isAllSaved) {
      attempt = 0;
    } else if (!retry && !isClosed) {
      retry = setTimeout(
        () => {
          retry = undefined;
          void save().then(report);
        },
        Math.min(firstRetryMs * 2 ** attempt++, MAX_RETRY_MS)
      );
      retry.unref();
    }
  };

  return {
    save,
    async saveAfterRun(chatId: string): Promise<void> {
      const project = await host.projects.projectOf(chatId);
      if (project) {
        host.keeper.markUnsaved(project.id);
      }

      if (!warned.has(chatId) && (await host.hasUnkeptFiles(chatId))) {
        warned.add(chatId);
        say(chatId, UNKEPT_NOTE);
      }

      told.set(chatId, told.get(chatId) ?? new Set());
      report(await save());
    },
    close(): void {
      isClosed = true;
      clearTimeout(retry);
    }
  };
}

export function watchActivity(host: AgentHost, { retryMs = FIRST_RETRY_MS } = {}) {
  const runningChats = () => host.threads.cachedIds().filter((id) => ['running', 'approval'].includes(host.sessions.statusOf(id) ?? ''));
  const runningJobs = () => {
    const jobs = host.threads.cachedIds().flatMap((id) => host.jobs.list(id));

    return jobs.filter((job) => job.status === 'running').length;
  };

  const saving = createSaving(host, retryMs);
  host.bus.on('turnEnded', ({ threadId }) => void saving.saveAfterRun(threadId).catch((error: unknown) => console.warn('[container] Saving failed:', error)));

  return {
    runningChats,
    save: saving.save,
    close: saving.close,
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
