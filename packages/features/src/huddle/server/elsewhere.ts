import type { HuddleRecords } from './records';
import { HuddleStore } from './store';

/** The unfinished huddles whose chat or one of whose members another server is running. Unknown counts as running: nothing is reset. */
export async function huddlesRunningElsewhere(records: HuddleRecords, isRunningElsewhere: (threadId: string) => Promise<boolean>): Promise<Set<string>> {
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
