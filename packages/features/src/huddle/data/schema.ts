import { col, defineSchema } from '@mempengy/feature-api/main';

/**
 * Declarative schema for the huddle feature.
 * Edit this file and run `npm run make:migration` to generate migration files in `packages/features/src/huddle/data/migrations/`.
 */
export const schema = defineSchema({
  huddles: {
    columns: {
      id: col.string(191, { primaryKey: true, notNull: true }),
      thread_id: col.string(191, { notNull: true }),
      status: col.string(64, { notNull: true }),
      goal: col.text({ notNull: true, default: '' }),
      budget_tokens: col.bigint({ notNull: true }),
      started_at: col.bigint({ notNull: true }),
      ended_at: col.bigint(),
      summary: col.text({ notNull: true, default: '' })
    },
    indexes: [{ name: 'huddles_thread', columns: ['thread_id'] }]
  },

  huddle_members: {
    columns: {
      thread_id: col.string(191, { primaryKey: true, notNull: true }),
      huddle_id: col.string(191, { notNull: true, references: { table: 'huddles', column: 'id', onDelete: 'cascade' } }),
      hat_id: col.string(191, { notNull: true }),
      name: col.text({ notNull: true }),
      status: col.string(64, { notNull: true }),
      note: col.text({ notNull: true, default: '' }),
      on_call: col.boolean({ notNull: true, default: 0 }),
      assumptions: col.json({ notNull: true, default: '[]' }),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'huddle_members_huddle', columns: ['huddle_id'] }]
  },

  huddle_messages: {
    columns: {
      id: col.autoId(),
      huddle_id: col.string(191, { notNull: true, references: { table: 'huddles', column: 'id', onDelete: 'cascade' } }),
      from: col.string(191, { notNull: true }),
      to: col.string(191),
      root_id: col.integer(),
      artifact_id: col.integer(),
      comment_id: col.integer(),
      quote: col.text({ notNull: true, default: '' }),
      body: col.text({ notNull: true }),
      depth: col.integer({ notNull: true, default: 0 }),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'huddle_messages_huddle', columns: ['huddle_id'] }]
  },

  huddle_questions: {
    columns: {
      id: col.autoId(),
      huddle_id: col.string(191, { notNull: true, references: { table: 'huddles', column: 'id', onDelete: 'cascade' } }),
      asked_by: col.string(191, { notNull: true }),
      message_id: col.integer({ notNull: true }),
      header: col.text({ notNull: true, default: '' }),
      question: col.text({ notNull: true }),
      options: col.json({ notNull: true }),
      recommendation: col.text({ notNull: true, default: '' }),
      why: col.text({ notNull: true, default: '' }),
      status: col.string(64, { notNull: true, default: 'open' }),
      answer: col.text({ notNull: true, default: '' }),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'huddle_questions_huddle', columns: ['huddle_id', 'status'] }]
  },

  huddle_inbox: {
    columns: {
      id: col.autoId(),
      recipient: col.string(191, { notNull: true }),
      message_id: col.integer({ notNull: true, references: { table: 'huddle_messages', column: 'id', onDelete: 'cascade' } }),
      delivered: col.boolean({ notNull: true, default: 0 })
    },
    indexes: [{ name: 'huddle_inbox_recipient', columns: ['recipient', 'delivered'] }]
  },

  hats: {
    columns: {
      id: col.string(191, { primaryKey: true, notNull: true }),
      name: col.text({ notNull: true }),
      initials: col.string(32, { notNull: true }),
      color: col.integer({ notNull: true }),
      short: col.text({ notNull: true, default: '' }),
      prompt: col.text({ notNull: true }),
      avatar: col.text(),
      model: col.text(),
      created_at: col.bigint({ notNull: true })
    }
  },

  chat_hats: {
    columns: {
      id: col.string(191, { primaryKey: true, notNull: true }),
      thread_id: col.string(191, { notNull: true }),
      name: col.text({ notNull: true }),
      initials: col.string(32, { notNull: true }),
      color: col.integer({ notNull: true }),
      short: col.text({ notNull: true, default: '' }),
      prompt: col.text({ notNull: true }),
      avatar: col.text(),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'chat_hats_thread', columns: ['thread_id'] }]
  },

  huddle_teams: {
    columns: {
      id: col.string(191, { primaryKey: true, notNull: true }),
      name: col.text({ notNull: true }),
      hat_ids: col.json({ notNull: true }),
      created_at: col.bigint({ notNull: true })
    }
  },

  huddle_focus: {
    columns: {
      thread_id: col.string(191, { primaryKey: true, notNull: true }),
      hat_id: col.string(191, { notNull: true })
    }
  },
  // One row per block of message, question and inbox numbers: see `row-ids.ts`.
  huddle_id_blocks: {
    columns: {
      id: col.autoId(),
      reserved_at: col.bigint({ notNull: true })
    }
  }
});
