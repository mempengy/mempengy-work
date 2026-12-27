import { col, defineSchema } from '../../storage';

export const schema = defineSchema({
  token_usage: {
    columns: {
      id: col.autoId(),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      at: col.bigint({ notNull: true }),
      thread_id: col.string(191),
      provider: col.string(191, { notNull: true }),
      model: col.string(191, { notNull: true }),
      input: col.bigint({ notNull: true }),
      output: col.bigint({ notNull: true }),
      cache_read: col.bigint({ notNull: true }),
      cache_write: col.bigint({ notNull: true }),
      reported: col.boolean({ notNull: true })
    },
    indexes: [
      { name: 'token_usage_at', columns: ['at'] },
      { name: 'token_usage_thread', columns: ['thread_id'] }
    ]
  }
});
