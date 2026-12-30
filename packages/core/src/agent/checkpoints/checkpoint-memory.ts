// What a MemorySaver holds of a chat, read and cut.
import type { MemorySaver } from '@langchain/langgraph';
import type { CheckpointHead } from '../../data/checkpoint-types';
import { isCompactionNote, typeOf } from '../internal-messages';

export type MsgLike = NonNullable<Parameters<typeof isCompactionNote>[0]>;

/** Whether the last turn in these messages is a manual compaction: its note, or the reply to it. */
export function endsInCompactTurn(msgs: MsgLike[] | undefined): boolean {
  if (!Array.isArray(msgs) || !msgs.length) {
    return false;
  }

  const last = msgs[msgs.length - 1];

  return isCompactionNote(last) || (typeOf(last) === 'ai' && isCompactionNote(msgs[msgs.length - 2]));
}

/** `checkpointId` and its ancestors in a thread's root namespace; empty when the checkpoint is unknown. */
export function rootAncestors(saver: MemorySaver, threadId: string, checkpointId: string): Set<string> {
  const keep = new Set<string>();
  const root = saver.storage[threadId]?.[''];
  let current: string | undefined = checkpointId;
  while (root && current && !keep.has(current) && root[current]) {
    keep.add(current);
    current = root[current][2] as string | undefined;
  }

  return keep;
}

/** The newest checkpoint of the root graph: their ids sort by the time they were made. */
export const latestRootOf = (saver: MemorySaver, threadId: string): string | null =>
  Object.keys(saver.storage[threadId]?.[''] ?? {})
    .sort()
    .at(-1) ?? null;

/** What is in memory of a chat, told as the data tells it. */
export function headInMemory(saver: MemorySaver, threadId: string): CheckpointHead {
  const prefix = `${JSON.stringify([threadId]).slice(0, -1)},`;
  const checkpoints = Object.values(saver.storage[threadId] ?? {}).reduce((total, namespace) => total + Object.keys(namespace).length, 0);
  const writes = Object.entries(saver.writes)
    .filter(([key]) => key.startsWith(prefix))
    .reduce((total, [, records]) => total + Object.keys(records).length, 0);

  return { latest: latestRootOf(saver, threadId), checkpoints, writes };
}

/** Drops from memory every write of a thread that `isDropped`. */
export function dropWrites(saver: MemorySaver, threadId: string, isDropped: (namespace: string, checkpointId: string) => boolean): void {
  const prefix = `${JSON.stringify([threadId]).slice(0, -1)},`;
  for (const key of Object.keys(saver.writes)) {
    if (!key.startsWith(prefix)) {
      continue;
    }

    const [, namespace, checkpointId] = JSON.parse(key) as [string, string, string];
    if (isDropped(namespace, checkpointId)) {
      delete saver.writes[key];
    }
  }
}

export const isSameHead = (left: CheckpointHead, right: CheckpointHead) =>
  left.latest === right.latest && left.checkpoints === right.checkpoints && left.writes === right.writes;

/** Drops from memory every checkpoint and write of a thread that is not in `keep`, nested namespaces included. */
export function pruneInMemory(saver: MemorySaver, threadId: string, keep: Set<string>): void {
  const namespaces = saver.storage[threadId];
  for (const namespace of Object.keys(namespaces ?? {})) {
    if (namespace !== '') {
      delete namespaces[namespace];
      continue;
    }

    for (const id of Object.keys(namespaces[namespace])) {
      if (!keep.has(id)) {
        delete namespaces[namespace][id];
      }
    }
  }

  dropWrites(saver, threadId, (namespace, checkpointId) => namespace !== '' || !keep.has(checkpointId));
}
