import type { AgentEvent, FinishedWork } from '@mempengy/shared/events';
import type { ChatAccess } from './chat-access';
import type { NetworkApprovals } from './agent/network-approvals';
import { PLAN_NOTE } from './agent/plan-mode';
import type { AgentService } from './agent/service';
import type { AttachmentStore } from './attachments';
import type { JobManager } from './jobs';
import type { ProjectStore } from './projects';
import type { RunHooks, TurnOutcome } from './run-hooks';
import type { SessionStore } from './sessions';
import type { Settings } from './settings';
import type { ThreadStore } from './threads';
import type { TurnRecorderDeps } from './turn-recorder';
import type { WorkspaceTracker } from './workspace';

export type { RunHooks };

export interface RunDeps extends TurnRecorderDeps {
  hooks?: RunHooks;
  settings: Pick<Settings, 'activeModel' | 'helperFor' | 'orchestrator' | 'permissionMode' | 'sandbox'>;
  threads: Pick<ThreadStore, 'get' | 'setModel' | 'canRetitle' | 'setGeneratedTitle' | 'cached' | 'cachedResourceThreadId' | 'cachedSandboxChoice'>;
  sessions: Pick<SessionStore, 'emit' | 'enqueue' | 'flush' | 'release' | 'user' | 'snapshot' | 'takeNext' | 'take'>;
  agent: Pick<AgentService, 'send' | 'resume' | 'answer' | 'compact' | 'stop' | 'latestCheckpointId' | 'title'>;
  attachments: Pick<AttachmentStore, 'resolve' | 'content'>;
  networkApprovals: Pick<NetworkApprovals, 'allow' | 'allowListening'>;
  jobs: Pick<JobManager, 'finished' | 'markTold'>;
  projects: Pick<ProjectStore, 'foldersOf' | 'rootOf' | 'instructionsOf' | 'allowCommand' | 'projectOf'>;
  tracker: Pick<WorkspaceTracker, 'snapshot'>;
  /** How long to wait after background work ends before waking the chat, so work that ends together is told together. */
  wakeDelayMs?: number;
  /** A turn ended for good (not paused for approval): how, and the chat's last message. */
  onTurnEnd?: (threadId: string, outcome: TurnOutcome, text: string) => void;
  /** What the host lends a chat for its turns, such as a person's own provider key. Without it a chat uses only what the server has. */
  access?: ChatAccess;
}

/** Put before a note that goes out on its own. It must not start with "[Mempengy] ", which marks a compaction note. */
export const WAKE_PREFACE =
  '(Automatic notice from the app, not a message from the user. Background work you started has ended: carry on with what it was for.)';

/** For a run that was cut off by the machine under it. The model does not know how its last step ended: it must look before it acts. */
export const RESUME_PREFACE =
  '(Automatic notice from the app, not a message from the user. Your previous turn was cut off when the server or the computer you were working on went away. ' +
  'The last action you took may or may not have finished, so check its result instead of assuming. Files you read before may have changed: read them again before you edit. ' +
  'Then carry on with what you were doing.)';

export const NO_MODEL = 'No model yet. Connect a provider in Settings.';

/** How a turn ended for good, or undefined for an event that does not end it. */
export const turnOutcome = (ev: AgentEvent): TurnOutcome | undefined => {
  if (ev.type === 'error') {
    return 'failed';
  }

  if (ev.type !== 'run_end' || ev.reason === 'interrupted') {
    return undefined;
  }

  return ev.reason === 'stopped' ? 'stopped' : 'done';
};

/**
 * The background jobs and workers that ended and the agent has not been told of. `news` leaves out what somebody stopped:
 * it is mentioned with the next message, but is no reason to interrupt or wake the agent.
 */
export function finishedWorkFor(deps: Pick<RunDeps, 'jobs' | 'hooks'>, threadId: string): { notes: string[]; news: FinishedWork[]; told: () => void } {
  const { jobs, hooks } = deps;
  const doneJobs = jobs.finished(threadId);
  const features = hooks?.finishedWork?.(threadId) ?? { notes: [], news: [], told: () => undefined };
  const notes: string[] = [];
  if (doneJobs.length) {
    notes.push(
      `[Mempengy] Background jobs finished since your last turn: ${doneJobs.map((j) => `${j.id} "${j.name}" ${j.status}${j.exitCode !== null ? ` (exit ${j.exitCode})` : ''}`).join('; ')}. Read their output with bash_output if it matters.`
    );
  }

  return {
    notes: [...notes, ...features.notes],
    news: [...doneJobs.filter((j) => j.status !== 'killed').map((j) => ({ kind: 'job' as const, name: j.name, status: j.status })), ...features.news],
    told: () => {
      jobs.markTold(doneJobs.map((j) => j.id));
      features.told();
    }
  };
}

/** What the agent is told along with a message, not shown in the transcript. `told` marks what is said only once: call it when the message goes out. */
export function notesForTurn(deps: Pick<RunDeps, 'threads' | 'jobs' | 'hooks'>, threadId: string): { notes: string[]; told: () => void } {
  const { threads, hooks } = deps;
  const chat = threads.cached(threadId);
  const background = finishedWorkFor(deps, threadId);
  const notes = [...(chat?.plan ? [PLAN_NOTE] : []), ...background.notes, ...(hooks?.notes?.(threadId) ?? [])];

  return { notes, told: background.told };
}

export async function generateThreadTitle(
  deps: Pick<RunDeps, 'settings' | 'threads' | 'agent'>,
  threadId: string,
  { model, prompt }: { model: string; prompt: string },
  emit: (ev: AgentEvent) => void
) {
  try {
    const { settings, threads, agent } = deps;
    const quick = settings.helperFor('quick');
    let title = await agent.title(threadId, quick || model, prompt);
    if (!title && quick && quick !== model) {
      title = await agent.title(threadId, model, prompt);
    }

    if (title && (await threads.setGeneratedTitle(threadId, title))) {
      emit({ type: 'title', title });
    }
  } catch {
    /* title generation is best-effort; never disrupt the run */
  }
}

/** What the chat last said (or the error that ended it), for a worker's report. */
export function lastTextOf(sessions: RunDeps['sessions'], threadId: string, ev: AgentEvent): string {
  if (ev.type === 'error') {
    return ev.message;
  }

  const blocks = sessions.snapshot(threadId).state.blocks;
  for (let i = blocks.length - 1; i >= 0 && blocks[i].kind !== 'user' && blocks[i].kind !== 'wake'; i--) {
    const block = blocks[i];
    if (block.kind === 'text' && block.text.trim()) {
      return block.text;
    }
  }

  return '';
}

/** The file as it was before the agent first changed it, so the Files tab can show what changed. */
export async function snapshotEditedFile(deps: Pick<RunDeps, 'tracker' | 'threads' | 'projects'>, threadId: string, path: unknown) {
  if (typeof path !== 'string') {
    return;
  }

  try {
    const { folders } = await deps.projects.foldersOf(threadId);
    await deps.tracker.snapshot(deps.threads.cachedResourceThreadId(threadId), await deps.projects.rootOf(threadId), path, folders);
  } catch {
    /* the folder is gone: the run is about to fail with a plain message */
  }
}
