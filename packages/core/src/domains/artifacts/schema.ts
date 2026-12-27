import { col, defineSchema } from '../../storage';

export const schema = defineSchema({
  artifacts: {
    columns: {
      id: col.autoId(),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      thread_id: col.string(191, { notNull: true, references: { table: 'threads', column: 'id', onDelete: 'cascade' } }),
      title: col.text({ notNull: true }),
      markdown: col.text({ notNull: true }),
      version: col.integer({ notNull: true }),
      revision: col.integer({ notNull: true, default: 1 }),
      updated_at: col.bigint({ notNull: true }),
      user_edited: col.boolean({ notNull: true, default: 0 }),
      kind: col.string(64, { notNull: true, default: 'doc' }),
      blob_key: col.string(191),
      format: col.string(64),
      actor: col.string(191, { notNull: true, default: 'persona' }),
      created_at: col.bigint(),
      author: col.string(191),
      author_name: col.text(),
      editor: col.string(191),
      editor_name: col.text()
    },
    indexes: [{ name: 'artifacts_thread', columns: ['thread_id', 'updated_at'] }],
    fullTextIndexes: [
      {
        name: 'artifacts_fts',
        columns: ['title', { column: 'markdown', as: 'body', whenIn: { column: 'kind', values: ['doc', 'file'] } }]
      }
    ]
  },

  artifact_versions: {
    columns: {
      id: col.autoId(),
      doc_id: col.integer({ notNull: true, references: { table: 'artifacts', column: 'id', onDelete: 'cascade' } }),
      version: col.integer({ notNull: true }),
      title: col.text({ notNull: true }),
      markdown: col.text({ notNull: true }),
      blob_key: col.string(191),
      at: col.bigint({ notNull: true }),
      actor: col.string(191, { notNull: true, default: 'persona' })
    },
    indexes: [{ name: 'artifact_versions_doc', columns: ['doc_id', 'id'] }]
  },

  doc_blocks: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      artifact_id: col.integer({ notNull: true, references: { table: 'artifacts', column: 'id', onDelete: 'cascade' } }),
      position: col.string(191, { notNull: true }),
      text: col.text({ notNull: true }),
      tight: col.boolean({ notNull: true, default: 0 }),
      changed_in: col.integer({ notNull: true, default: 1 })
    },
    indexes: [{ name: 'doc_blocks_artifact', columns: ['artifact_id', 'position'] }]
  },

  doc_block_versions: {
    columns: {
      id: col.autoId(),
      version_id: col.integer({ notNull: true, references: { table: 'artifact_versions', column: 'id', onDelete: 'cascade' } }),
      block_id: col.string(191, { notNull: true }),
      position: col.integer({ notNull: true }),
      text: col.text({ notNull: true }),
      tight: col.boolean({ notNull: true, default: 0 })
    },
    indexes: [{ name: 'doc_block_versions_version', columns: ['version_id', 'position'] }]
  },

  artifact_claim_waits: {
    columns: {
      id: col.autoId(),
      artifact_id: col.integer({ notNull: true, references: { table: 'artifacts', column: 'id', onDelete: 'cascade' } }),
      part: col.string(191, { notNull: true }),
      block_id: col.string(191, { notNull: true, default: '' }),
      actor: col.string(191, { notNull: true })
    },
    indexes: [{ name: 'artifact_claim_waits_place', columns: ['artifact_id', 'actor', 'part', 'block_id'], unique: true }]
  },

  artifact_claims: {
    columns: {
      id: col.autoId(),
      artifact_id: col.integer({ notNull: true, references: { table: 'artifacts', column: 'id', onDelete: 'cascade' } }),
      part: col.string(191, { notNull: true }),
      block_id: col.string(191, { notNull: true, default: '' }),
      actor: col.string(191, { notNull: true }),
      expires_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'artifact_claims_block', columns: ['artifact_id', 'part', 'block_id'], unique: true }]
  }
});
