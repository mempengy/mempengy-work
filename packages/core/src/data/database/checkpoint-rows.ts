// The rows of a chat's saved graph state, read and written inside a transaction. They carry no owner of their own: whoever calls has
// looked the chat up first.
import type { Selectable } from 'kysely';
import type { AppDb, LgCheckpointsTable, LgWritesTable } from '../../domains';
import type { StoredCheckpoint, StoredMessage, StoredWrite } from '../checkpoint-types';
import type { DbTransaction } from './doc-blocks';

/** How many rows one statement names, far below what any engine takes. */
const BATCH = 200;

export const toBytes = (bytes: Uint8Array) => new Uint8Array(bytes);
const toHolds = (json: string | null) => (json === null ? null : (JSON.parse(json) as string[]));

export const toCheckpoint = (row: Selectable<LgCheckpointsTable>): StoredCheckpoint => ({
  ns: row.ns,
  id: row.id,
  parent: row.parent,
  checkpoint: toBytes(row.checkpoint),
  metadata: toBytes(row.metadata),
  holds: toHolds(row.message_hashes)
});

export const toWrite = (row: Selectable<LgWritesTable>): StoredWrite => ({
  ns: row.ns,
  checkpointId: row.checkpoint_id,
  taskId: row.task_id,
  index: row.idx,
  channel: row.channel,
  value: toBytes(row.value),
  path: row.path,
  holds: toHolds(row.message_hashes)
});

function inBatches<Value>(values: Value[]): Value[][] {
  const batches: Value[][] = [];
  for (let i = 0; i < values.length; i += BATCH) {
    batches.push(values.slice(i, i + BATCH));
  }

  return batches;
}

/** Keeps the messages sent, and says which of those held are not kept. */
export async function keepMessages(tx: DbTransaction, threadId: string, holds: string[], messages: StoredMessage[]): Promise<string[]> {
  const sent = new Set(messages.map((message) => message.hash));
  const missing = new Set(holds.filter((hash) => !sent.has(hash)));
  for (const batch of inBatches([...missing])) {
    const kept = await tx.selectFrom('lg_messages').select('hash').where('thread', '=', threadId).where('hash', 'in', batch).execute();
    for (const row of kept) {
      missing.delete(row.hash);
    }
  }

  if (missing.size) {
    return [...missing];
  }

  for (const message of messages) {
    await tx
      .insertInto('lg_messages')
      .values({ thread: threadId, hash: message.hash, message: Buffer.from(message.message) })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
  }

  return [];
}

export async function putCheckpoint(tx: DbTransaction, threadId: string, checkpoint: StoredCheckpoint): Promise<void> {
  const content = {
    checkpoint: Buffer.from(checkpoint.checkpoint),
    metadata: Buffer.from(checkpoint.metadata),
    parent: checkpoint.parent,
    message_hashes: checkpoint.holds === null ? null : JSON.stringify(checkpoint.holds)
  };
  await tx
    .insertInto('lg_checkpoints')
    .values({ thread: threadId, ns: checkpoint.ns, id: checkpoint.id, ...content })
    .onConflict((conflict) => conflict.columns(['thread', 'ns', 'id']).doUpdateSet(content))
    .execute();
}

export async function putWrite(tx: DbTransaction, threadId: string, write: StoredWrite): Promise<void> {
  const content = {
    channel: write.channel,
    value: Buffer.from(write.value),
    path: write.path,
    message_hashes: write.holds === null ? null : JSON.stringify(write.holds)
  };
  const insert = tx
    .insertInto('lg_writes')
    .values({ idx: write.index, thread: threadId, ns: write.ns, checkpoint_id: write.checkpointId, task_id: write.taskId, ...content });
  await insert
    .onConflict((conflict) =>
      write.index < 0 ? conflict.columns(['thread', 'ns', 'checkpoint_id', 'task_id', 'idx']).doUpdateSet(content) : conflict.doNothing()
    )
    .execute();
}

/** A checkpoint of the root graph and everything it came from. */
async function ancestorsOf(tx: DbTransaction, threadId: string, checkpointId: string): Promise<Set<string>> {
  const rows = await tx.selectFrom('lg_checkpoints').select(['id', 'parent']).where('thread', '=', threadId).where('ns', '=', '').execute();
  const parents = new Map(rows.map((row) => [row.id, row.parent]));
  const found = new Set<string>();
  let current: string | null = checkpointId;
  while (current && !found.has(current) && parents.has(current)) {
    found.add(current);
    current = parents.get(current) ?? null;
  }

  if (!found.size) {
    throw new Error(`Checkpoint ${checkpointId} was not found for this conversation.`);
  }

  return found;
}

export async function deleteState(tx: DbTransaction, threadId: string): Promise<void> {
  await tx.deleteFrom('lg_checkpoints').where('thread', '=', threadId).execute();
  await tx.deleteFrom('lg_writes').where('thread', '=', threadId).execute();
  await tx.deleteFrom('lg_messages').where('thread', '=', threadId).execute();
}

/** Drops the messages no checkpoint and no write of the chat holds. */
async function dropUnheld(tx: DbTransaction, threadId: string): Promise<void> {
  const rows = [
    ...(await tx.selectFrom('lg_checkpoints').select('message_hashes').where('thread', '=', threadId).execute()),
    ...(await tx.selectFrom('lg_writes').select('message_hashes').where('thread', '=', threadId).execute())
  ];
  const held = new Set(rows.flatMap((row) => toHolds(row.message_hashes) ?? []));
  const messages = await tx.selectFrom('lg_messages').select('hash').where('thread', '=', threadId).execute();
  const unheld = messages.map((row) => row.hash).filter((hash) => !held.has(hash));
  for (const batch of inBatches(unheld)) {
    await tx.deleteFrom('lg_messages').where('thread', '=', threadId).where('hash', 'in', batch).execute();
  }
}

/** Cuts the state back to exactly that checkpoint of the root graph, or to nothing when null. */
export async function cutState(tx: DbTransaction, threadId: string, upToCheckpointId: string | null): Promise<void> {
  if (upToCheckpointId === null) {
    await deleteState(tx, threadId);

    return;
  }

  const kept = await ancestorsOf(tx, threadId, upToCheckpointId);
  const checkpoints = await tx.selectFrom('lg_checkpoints').select(['ns', 'id']).where('thread', '=', threadId).execute();
  for (const row of checkpoints) {
    if (row.ns !== '' || !kept.has(row.id)) {
      await tx.deleteFrom('lg_checkpoints').where('thread', '=', threadId).where('ns', '=', row.ns).where('id', '=', row.id).execute();
    }
  }

  const writes = await tx.selectFrom('lg_writes').select(['ns', 'checkpoint_id']).distinct().where('thread', '=', threadId).execute();
  for (const row of writes) {
    if (row.ns !== '' || !kept.has(row.checkpoint_id)) {
      await tx.deleteFrom('lg_writes').where('thread', '=', threadId).where('ns', '=', row.ns).where('checkpoint_id', '=', row.checkpoint_id).execute();
    }
  }

  await dropUnheld(tx, threadId);
}

/** Copies the state to another chat: everything (undefined), nothing (null), or one checkpoint of the root graph and its ancestors. */
export async function copyState(tx: DbTransaction, fromThreadId: string, toThreadId: string, upToCheckpointId?: string | null): Promise<void> {
  if (upToCheckpointId === null) {
    return;
  }

  const kept = upToCheckpointId === undefined ? null : await ancestorsOf(tx, fromThreadId, upToCheckpointId);
  const isKept = (ns: string, id: string) => kept === null || (ns === '' && kept.has(id));
  const checkpoints = await tx.selectFrom('lg_checkpoints').selectAll().where('thread', '=', fromThreadId).execute();
  const writes = await tx.selectFrom('lg_writes').selectAll().where('thread', '=', fromThreadId).execute();
  const held = new Set<string>();
  for (const row of checkpoints.filter((candidate) => isKept(candidate.ns, candidate.id))) {
    await putCheckpoint(tx, toThreadId, toCheckpoint(row));
    for (const hash of toHolds(row.message_hashes) ?? []) {
      held.add(hash);
    }
  }

  for (const row of writes.filter((candidate) => isKept(candidate.ns, candidate.checkpoint_id))) {
    await putWrite(tx, toThreadId, toWrite(row));
    for (const hash of toHolds(row.message_hashes) ?? []) {
      held.add(hash);
    }
  }

  for (const batch of inBatches([...held])) {
    const messages = await tx.selectFrom('lg_messages').selectAll().where('thread', '=', fromThreadId).where('hash', 'in', batch).execute();
    for (const row of messages) {
      await tx
        .insertInto('lg_messages')
        .values({ ...row, thread: toThreadId, message: Buffer.from(row.message) })
        .onConflict((conflict) => conflict.doNothing())
        .execute();
    }
  }
}

/** Whether the chat is the caller's: that read is narrowed to the owner. */
export async function isOwnChat(executor: Pick<AppDb, 'selectFrom'>, threadId: string): Promise<boolean> {
  return Boolean(await executor.selectFrom('threads').select('id').where('id', '=', threadId).executeTakeFirst());
}
