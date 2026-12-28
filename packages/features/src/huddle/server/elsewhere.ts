import type { FeatureContext } from '@mempengy/feature-api/main';
import type { HuddleRecords } from './records';
import { HuddleStore } from './store';

/**
 * MERGE: the feature context has no way to ask this yet. Core is to give `isRunningElsewhere`, backed by `RunLeases.isHeldElsewhere`.
 * Without it nothing is taken to run elsewhere, as with one server.
 */
export type LeaseAwareContext = FeatureContext & { isRunningElsewhere?: (threadId: string) => Promise<boolean> };

/** The unfinished huddles whose chat or one of whose members another server is running. Unknown counts as running: nothing is reset. */
export async function huddlesRunningElsewhere(
  records: HuddleRecords,
  isRunningElsewhere: (threadId: string) => Promise<boolean> = async () => false
): Promise<Set<string>> {
  const huddles = new HuddleStore(records);
  const elsewhere = new Set<string>();
  for (const huddle of huddles.unfinished()) {
    const threadIds = [huddle.threadId, ...huddles.members(huddle.id).map((member) => member.threadId)];
    const held = await Promise.all(threadIds.map((threadId) => isRunningElsewhere(threadId).catch(() => true)));
    if (held.includes(true)) {
      elsewhere.add(huddle.id);
    }
  }

  return elsewhere;
}
