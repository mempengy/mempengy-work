import { col, defineSchema } from './schema-dsl';

/**
 * Declarative core database schema.
 * Edit this file and run `npm run make:migration` to generate Kysely migration files in `src/main/persistence/migrations/`.
 */
export const schema = defineSchema({
  _feature_migrations: {
    columns: {
      feature_id: col.text({ notNull: true }),
      step: col.integer({ notNull: true }),
      applied_at: col.bigint({ notNull: true })
    },
    primaryKey: ['feature_id', 'step']
  },

  workspaces: {
    columns: {
      id: col.text({ primaryKey: true }),
      owner_id: col.text({ notNull: true, default: 'local' }),
      name: col.text({ notNull: true }),
      created_at: col.bigint({ notNull: true })
    }
  },

  projects: {
    columns: {
      id: col.text({ primaryKey: true }),
      owner_id: col.text({ notNull: true, default: 'local' }),
      workspace_id: col.text({ notNull: true, references: { table: 'workspaces', column: 'id', onDelete: 'cascade' } }),
      name: col.text({ notNull: true }),
      instructions: col.text({ notNull: true, default: '' }),
      folder_path: col.text(),
      extra_folders: col.text({ notNull: true, default: '[]' }),
      mode: col.text({ notNull: true, default: 'work' }),
      allowed_commands: col.text({ notNull: true, default: '[]' }),
      created_at: col.bigint({ notNull: true })
    }
  },

  threads: {
    columns: {
      id: col.text({ primaryKey: true }),
      owner_id: col.text({ notNull: true, default: 'local' }),
      title: col.text({ notNull: true }),
      title_source: col.text(),
      kind: col.text(),
      workspace: col.text(),
      model: col.text({ notNull: true }),
      created_at: col.bigint({ notNull: true }),
      updated_at: col.bigint({ notNull: true }),
      project_id: col.text(),
      parent_thread_id: col.text(),
      workspace_id: col.text(),
      mode: col.text({ notNull: true, default: 'work' }),
      plan: col.integer({ notNull: true, default: 0 }),
      permission: col.text(),
      sandbox: col.integer()
    },
    indexes: [
      { name: 'threads_updated', columns: ['updated_at'] },
      { name: 'threads_owner', columns: ['owner_id', 'updated_at'] }
    ]
  },

  items: {
    columns: {
      id: col.autoId(),
      thread_id: col.text({ notNull: true, references: { table: 'threads', column: 'id', onDelete: 'cascade' } }),
      kind: col.text({ notNull: true }),
      json: col.text({ notNull: true }),
      at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'items_thread', columns: ['thread_id', 'id'] }]
  },

  thread_meta: {
    columns: {
      thread_id: col.text({ primaryKey: true, references: { table: 'threads', column: 'id', onDelete: 'cascade' } }),
      queue: col.text(),
      usage: col.text()
    }
  },

  chat_modes: {
    columns: {
      thread_id: col.text({ notNull: true, references: { table: 'threads', column: 'id', onDelete: 'cascade' } }),
      feature: col.text({ notNull: true })
    },
    primaryKey: ['thread_id', 'feature']
  },

  side_chats: {
    columns: {
      thread_id: col.text({ primaryKey: true, references: { table: 'threads', column: 'id', onDelete: 'cascade' } }),
      source_type: col.text({ notNull: true }),
      source_label: col.text({ notNull: true }),
      quote: col.text({ notNull: true })
    }
  },

  blobs: {
    columns: {
      key: col.text({ primaryKey: true }),
      owner_id: col.text({ notNull: true, default: 'local' }),
      content_type: col.text({ notNull: true }),
      filename: col.text(),
      size: col.bigint({ notNull: true }),
      created_at: col.bigint({ notNull: true })
    }
  },

  artifacts: {
    columns: {
      id: col.autoId(),
      owner_id: col.text({ notNull: true, default: 'local' }),
      thread_id: col.text({ notNull: true, references: { table: 'threads', column: 'id', onDelete: 'cascade' } }),
      title: col.text({ notNull: true }),
      markdown: col.text({ notNull: true }),
      version: col.integer({ notNull: true }),
      revision: col.integer({ notNull: true, default: 1 }),
      updated_at: col.bigint({ notNull: true }),
      user_edited: col.integer({ notNull: true, default: 0 }),
      kind: col.text({ notNull: true, default: 'doc' }),
      blob_key: col.text(),
      format: col.text(),
      actor: col.text({ notNull: true, default: 'persona' }),
      created_at: col.bigint(),
      author: col.text(),
      author_name: col.text(),
      editor: col.text(),
      editor_name: col.text()
    },
    indexes: [{ name: 'artifacts_thread', columns: ['thread_id', 'updated_at'] }]
  },

  artifact_versions: {
    columns: {
      id: col.autoId(),
      doc_id: col.integer({ notNull: true, references: { table: 'artifacts', column: 'id', onDelete: 'cascade' } }),
      version: col.integer({ notNull: true }),
      title: col.text({ notNull: true }),
      markdown: col.text({ notNull: true }),
      blob_key: col.text(),
      at: col.bigint({ notNull: true }),
      actor: col.text({ notNull: true, default: 'persona' })
    },
    indexes: [{ name: 'artifact_versions_doc', columns: ['doc_id', 'id'] }]
  },

  comments: {
    columns: {
      id: col.autoId(),
      owner_id: col.text({ notNull: true, default: 'local' }),
      thread_id: col.text({ notNull: true, references: { table: 'threads', column: 'id', onDelete: 'cascade' } }),
      parent_id: col.integer({ references: { table: 'comments', column: 'id', onDelete: 'cascade' } }),
      quote: col.text({ notNull: true, default: '' }),
      anchor: col.text(),
      original_quote: col.text(),
      pin: col.text(),
      block_ids: col.text(),
      block_text: col.text(),
      body: col.text({ notNull: true }),
      author: col.text({ notNull: true }),
      resolved: col.integer({ notNull: true, default: 0 }),
      created_at: col.bigint({ notNull: true }),
      doc_id: col.integer({ notNull: true, default: 0 })
    },
    indexes: [{ name: 'comments_thread', columns: ['thread_id', 'id'] }]
  },

  lg_checkpoints: {
    columns: {
      thread: col.text({ notNull: true }),
      ns: col.text({ notNull: true }),
      id: col.text({ notNull: true }),
      checkpoint: col.binary({ notNull: true }),
      metadata: col.binary({ notNull: true }),
      parent: col.text()
    },
    primaryKey: ['thread', 'ns', 'id']
  },

  lg_writes: {
    columns: {
      thread: col.text({ notNull: true }),
      ns: col.text({ notNull: true }),
      checkpoint_id: col.text({ notNull: true }),
      task_id: col.text({ notNull: true }),
      idx: col.integer({ notNull: true }),
      channel: col.text({ notNull: true }),
      value: col.binary({ notNull: true }),
      path: col.text({ notNull: true })
    },
    primaryKey: ['thread', 'ns', 'checkpoint_id', 'task_id', 'idx']
  },

  token_usage: {
    columns: {
      id: col.autoId(),
      owner_id: col.text({ notNull: true, default: 'local' }),
      at: col.bigint({ notNull: true }),
      thread_id: col.text(),
      provider: col.text({ notNull: true }),
      model: col.text({ notNull: true }),
      input: col.bigint({ notNull: true }),
      output: col.bigint({ notNull: true }),
      cache_read: col.bigint({ notNull: true }),
      cache_write: col.bigint({ notNull: true }),
      reported: col.integer({ notNull: true })
    },
    indexes: [
      { name: 'token_usage_at', columns: ['at'] },
      { name: 'token_usage_thread', columns: ['thread_id'] }
    ]
  },

  doc_blocks: {
    columns: {
      id: col.text({ primaryKey: true }),
      artifact_id: col.integer({ notNull: true, references: { table: 'artifacts', column: 'id', onDelete: 'cascade' } }),
      position: col.text({ notNull: true }),
      text: col.text({ notNull: true }),
      tight: col.integer({ notNull: true, default: 0 }),
      changed_in: col.integer({ notNull: true, default: 1 })
    },
    indexes: [{ name: 'doc_blocks_artifact', columns: ['artifact_id', 'position'] }]
  },

  doc_block_versions: {
    columns: {
      id: col.autoId(),
      version_id: col.integer({ notNull: true, references: { table: 'artifact_versions', column: 'id', onDelete: 'cascade' } }),
      block_id: col.text({ notNull: true }),
      position: col.integer({ notNull: true }),
      text: col.text({ notNull: true }),
      tight: col.integer({ notNull: true, default: 0 })
    },
    indexes: [{ name: 'doc_block_versions_version', columns: ['version_id', 'position'] }]
  },

  artifact_claim_waits: {
    columns: {
      id: col.autoId(),
      artifact_id: col.integer({ notNull: true, references: { table: 'artifacts', column: 'id', onDelete: 'cascade' } }),
      part: col.text({ notNull: true }),
      block_id: col.text({ notNull: true, default: '' }),
      actor: col.text({ notNull: true })
    },
    indexes: [{ name: 'artifact_claim_waits_place', columns: ['artifact_id', 'actor', 'part', 'block_id'], unique: true }]
  },

  artifact_claims: {
    columns: {
      id: col.autoId(),
      artifact_id: col.integer({ notNull: true, references: { table: 'artifacts', column: 'id', onDelete: 'cascade' } }),
      part: col.text({ notNull: true }),
      block_id: col.text({ notNull: true, default: '' }),
      actor: col.text({ notNull: true }),
      expires_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'artifact_claims_block', columns: ['artifact_id', 'part', 'block_id'], unique: true }]
  }
});
