import { col, defineSchema } from '@mempengy/feature-api/main';

/**
 * Declarative schema for the computer feature.
 * Edit this file and run `npm run make:migration` to generate migration files in `packages/features/src/computer/data/migrations/`.
 */
export const schema = defineSchema({
  chat_access: {
    columns: {
      thread_id: col.string(191, { primaryKey: true }),
      is_allowed: col.boolean({ notNull: true, default: 0 }),
      apps: col.json({ notNull: true, default: '[]' })
    }
  }
});
