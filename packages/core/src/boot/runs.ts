import { findOrphanedRuns } from '../data/database/control-plane';
import { SessionStore } from '../sessions';
import type { Models } from './models';

export { connectSessions, createRuns, type RunParts, type Runs } from './coordinator';

/** The window's view of each chat, for everyone: each chat in it has an owner. */
export function createSessions(models: Pick<Models, 'appDb' | 'threads' | 'transcripts'>) {
  const sessions = new SessionStore(models.threads, models.transcripts);

  // Every user's interrupted runs end here, so the start-up sweep sees all of them rather than only the local user's.
  void sessions.recover(() => findOrphanedRuns(models.appDb)); // runs cut short by the last quit end as stopped before any window looks

  return sessions;
}
