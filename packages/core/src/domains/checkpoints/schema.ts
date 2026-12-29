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
      spill_manifest: col.text()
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
      path: col.text({ notNull: true })
    },
    primaryKey: ['thread', 'ns', 'checkpoint_id', 'task_id', 'idx']
  }
});
