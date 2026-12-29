import { col, defineSchema } from '../../storage';

export const schema = defineSchema({
  lg_checkpoints: {
    columns: {
      thread: col.string(191, { notNull: true }),
      ns: col.string(191, { notNull: true }),
      id: col.string(191, { notNull: true }),
      checkpoint: col.binary({ notNull: true }),
      metadata: col.binary({ notNull: true }),
      parent: col.string(191),
      /** The hashes of the messages left out of `checkpoint`, as a JSON list. Null for a row that holds its messages itself. */
      message_hashes: col.text()
    },
    primaryKey: ['thread', 'ns', 'id']
  },

  lg_writes: {
    columns: {
      thread: col.string(191, { notNull: true }),
      ns: col.string(191, { notNull: true }),
      checkpoint_id: col.string(191, { notNull: true }),
      task_id: col.string(191, { notNull: true }),
      idx: col.integer({ notNull: true }),
      channel: col.string(191, { notNull: true }),
      value: col.binary({ notNull: true }),
      path: col.text({ notNull: true }),
      message_hashes: col.text()
    },
    primaryKey: ['thread', 'ns', 'checkpoint_id', 'task_id', 'idx']
  },

  /** A message of a chat's saved graph state, kept once however many checkpoints and writes hold it. */
  lg_messages: {
    columns: {
      thread: col.string(191, { notNull: true }),
      hash: col.string(64, { notNull: true }),
      message: col.binary({ notNull: true })
    },
    primaryKey: ['thread', 'hash']
  }
});
