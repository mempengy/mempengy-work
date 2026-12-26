import { col, defineSchema } from '../../../src/feature-api/main';

/**
 * Declarative schema for the computer feature.
 * Edit this file and run `npm run make:migration` to generate migration files in `contrib/computer/server/migrations/`.
 */
export const schema = defineSchema({
  chat_access: {
    columns: {
      thread_id: col.text({ primaryKey: true }),
      is_allowed: col.integer({ notNull: true, default: 0 }),
      apps: col.text({ notNull: true, default: '[]' })
    }
  }
});
