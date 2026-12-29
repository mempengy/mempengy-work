import { col, defineSchema } from '@mempengy/feature-api/main';

/**
 * Declarative schema for the worker feature.
 * Edit this file and run `npm run make:migration` to generate migration files in `packages/features/src/worker/data/migrations/`.
 */
export const schema = defineSchema({
  workers: {
    columns: {
      thread_id: col.string(191, { primaryKey: true }),
      parent_thread_id: col.string(191, { notNull: true }),
      name: col.text({ notNull: true }),
      branch: col.text({ notNull: true }),
      path: col.text({ notNull: true }),
      base_commit: col.string(191, { notNull: true }),
      status: col.string(64, { notNull: true }),
      summary: col.text({ notNull: true, default: '' }),
      notified: col.boolean({ notNull: true, default: 0 }),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'workers_parent', columns: ['parent_thread_id'] }]
  }
});
