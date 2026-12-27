import { afterRun } from '@mempengy/shared/queue';
import { LeaseHeldError, runWithLease, type HeldLease, type RunLeases } from './run-leases';
import type { ThreadStore } from './db';
import type { TranscriptStore } from './transcript-store';

interface Parts {
  threads: Pick<ThreadStore, 'meta' | 'setQueue'>;
  transcripts: Pick<TranscriptStore, 'orphanedRuns' | 'appendEvent'>;
  leases?: RunLeases;
  /** A run going on in this very process is not an orphan. */
  isRunning: (threadId: string) => boolean;
}

/**
 * Run once at startup. A run that was under way when the server went away has no end in its log: end it as cut off, so it reads as
 * stopped everywhere and can be resumed, and hold its queue (the user decides whether the waiting messages still make sense). A chat
 * another server still holds a live lease on is left alone. Returns the chats fixed.
 */
export async function recoverLostRuns({ threads, transcripts, leases, isRunning }: Parts): Promise<string[]> {
  const fixed: string[] = [];
  for (const threadId of await transcripts.orphanedRuns()) {
    if (isRunning(threadId)) {
      continue;
    }

    const lease = await takeOrphan(leases, threadId);
    if (lease === false) {
      continue;
    }

    try {
      // Under the new epoch, so the run that was cut off cannot write after this if it comes back.
      await (lease ? runWithLease(lease, () => endLost({ threads, transcripts }, threadId)) : endLost({ threads, transcripts }, threadId));
      fixed.push(threadId);
    } finally {
      await lease?.release();
    }
  }

  return fixed;
}

/** The lease on a chat whose run was cut off, taken so the run's own server cannot go on writing; false when another server holds it. */
async function takeOrphan(leases: RunLeases | undefined, threadId: string): Promise<HeldLease | null | false> {
  if (!leases) {
    return null;
  }

  try {
    return await leases.hold(threadId, () => undefined);
  } catch (e) {
    if (e instanceof LeaseHeldError) {
      return false;
    }

    throw e;
  }
}

async function endLost({ threads, transcripts }: Pick<Parts, 'threads' | 'transcripts'>, threadId: string) {
  await transcripts.appendEvent(threadId, { type: 'run_end', threadId, reason: 'stopped', cause: 'lost' });
  const { queue } = await threads.meta(threadId);
  if (queue) {
    await threads.setQueue(threadId, afterRun(queue, 'stopped'));
  }
}
