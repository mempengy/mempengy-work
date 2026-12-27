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
  },

  /** One row per stored blob, so that what a user has stored is a sum, and a user's blobs can be found without listing the bucket. */
  blob_usage: {
    columns: {
      blob_key: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      /** The namespace the blob lives in (`attachments`, `contrib-visuals`), `/` for nested ones; empty for the root. */
      scope: col.string(191, { notNull: true, default: '' }),
      size: col.bigint({ notNull: true }),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'blob_usage_owner', columns: ['owner_id', 'scope'] }]
  }
});
