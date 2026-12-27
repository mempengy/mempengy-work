import { col, defineSchema } from '../../../src/feature-api/main';

/**
 * Declarative schema for the visuals feature (tracks shown item bundles backed by BlobStore).
 */
export const schema = defineSchema({
  visuals_shown: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      thread_id: col.string(191, { notNull: true }),
      files_json: col.json({ notNull: true }),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'visuals_shown_thread', columns: ['thread_id'] }]
  }
});
