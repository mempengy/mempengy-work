import { col, defineSchema } from '../../storage';

export const schema = defineSchema({
  threads: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      title: col.text({ notNull: true }),
      title_source: col.string(64),
      kind: col.string(64),
      workspace: col.text(),
      model: col.text({ notNull: true }),
      created_at: col.bigint({ notNull: true }),
      updated_at: col.bigint({ notNull: true }),
      project_id: col.string(191),
      parent_thread_id: col.string(191),
      workspace_id: col.string(191),
      mode: col.string(64, { notNull: true, default: 'work' }),
      plan: col.boolean({ notNull: true, default: 0 }),
      permission: col.string(64),
      sandbox: col.boolean()
    },
    indexes: [
      { name: 'threads_updated', columns: ['updated_at'] },
      { name: 'threads_owner', columns: ['owner_id', 'updated_at'] }
    ],
    fullTextIndexes: [{ name: 'thread_titles_fts', columns: ['title'] }]
  },

  items: {
    columns: {
      id: col.autoId(),
      thread_id: col.string(191, { notNull: true, references: { table: 'threads', column: 'id', onDelete: 'cascade' } }),
      kind: col.string(64, { notNull: true }),
      json: col.json({ notNull: true }),
      at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'items_thread', columns: ['thread_id', 'id'] }],
    fullTextIndexes: [{ name: 'items_fts', columns: [{ column: 'json', as: 'text', jsonField: 'text' }] }]
  },

  thread_meta: {
    columns: {
      thread_id: col.string(191, { primaryKey: true, references: { table: 'threads', column: 'id', onDelete: 'cascade' } }),
      queue: col.json(),
      usage: col.json()
    }
  },

  chat_modes: {
    columns: {
      thread_id: col.string(191, { notNull: true, references: { table: 'threads', column: 'id', onDelete: 'cascade' } }),
      feature: col.string(191, { notNull: true })
    },
    primaryKey: ['thread_id', 'feature']
  },

  side_chats: {
    columns: {
      thread_id: col.string(191, { primaryKey: true, references: { table: 'threads', column: 'id', onDelete: 'cascade' } }),
      source_type: col.string(64, { notNull: true }),
      source_label: col.text({ notNull: true }),
      quote: col.text({ notNull: true })
    }
  }
});
