// Ends the runs of a user that no container can still be working on, so that their chats read as stopped and can be resumed.
import { findOrphanedRuns } from '../../data/database/control-plane';
import type { DatabaseData } from '../../data/database';
import type { AppDb } from '../../domains';
import { recoverLostRuns } from '../../session-recovery';
import { TranscriptStore } from '../../transcript-store';

export async function recoverCutOffRuns(appDb: AppDb, stores: Pick<DatabaseData, 'threads' | 'transcripts'>, ownerId: string): Promise<string[]> {
  return recoverLostRuns({
    threads: stores.threads,
    transcripts: new TranscriptStore(stores.transcripts, { ownerOf: () => ownerId }),
    findOrphans: () => findOrphanedRuns(appDb, ownerId),
    // The lease was just raised or ended: nothing is running them.
    isRunning: () => false
  });
}
