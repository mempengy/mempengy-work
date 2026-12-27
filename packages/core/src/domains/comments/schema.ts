import { col, defineSchema } from '../../storage';

export const schema = defineSchema({
  comments: {
    columns: {
      id: col.autoId(),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      thread_id: col.string(191, { notNull: true, references: { table: 'threads', column: 'id', onDelete: 'cascade' } }),
      parent_id: col.integer({ references: { table: 'comments', column: 'id', onDelete: 'cascade' } }),
      quote: col.text({ notNull: true, default: '' }),
      anchor: col.text(),
      original_quote: col.text(),
      pin: col.text(),
      block_ids: col.json(),
      block_text: col.text(),
      body: col.text({ notNull: true }),
      author: col.string(191, { notNull: true }),
      resolved: col.boolean({ notNull: true, default: 0 }),
      created_at: col.bigint({ notNull: true }),
      doc_id: col.integer({ notNull: true, default: 0 })
    },
    indexes: [{ name: 'comments_thread', columns: ['thread_id', 'id'] }]
  }
});
