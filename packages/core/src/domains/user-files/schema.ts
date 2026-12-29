import { col, defineSchema } from '../../storage';

/**
 * What a server with containers keeps for each user besides their chats: settings and connectors as small documents, skills and plugins
 * as packed archives, and the saved work of their projects. These rows are the one place that holds them.
 */
export const schema = defineSchema({
  /** `settings.json`, `secrets.json` and the like. The row with an empty name is what a change locks. */
  user_documents: {
    columns: {
      owner_id: col.string(191, { notNull: true }),
      name: col.string(191, { notNull: true }),
      content: col.text({ notNull: true }),
      updated_at: col.bigint({ notNull: true })
    },
    primaryKey: ['owner_id', 'name']
  },
  /** A skill or plugin, packed. The archive is a blob that is never changed: a new version is a new one. */
  user_archives: {
    columns: {
      owner_id: col.string(191, { notNull: true }),
      kind: col.string(16, { notNull: true }),
      name: col.string(191, { notNull: true }),
      /** The SHA-256 of the archive, which it is fetched by. */
      hash: col.string(64, { notNull: true }),
      blob_key: col.string(191, { notNull: true }),
      size: col.bigint({ notNull: true }),
      is_enabled: col.integer({ notNull: true }),
      updated_at: col.bigint({ notNull: true })
    },
    primaryKey: ['owner_id', 'kind', 'name']
  },
  /** A part of saved work as it was uploaded: a bundle or the changed files. */
  saved_work_parts: {
    columns: {
      owner_id: col.string(191, { notNull: true }),
      project_id: col.string(191, { notNull: true }),
      part: col.string(191, { notNull: true }),
      blob_key: col.string(191, { notNull: true }),
      size: col.bigint({ notNull: true }),
      created_at: col.bigint({ notNull: true })
    },
    primaryKey: ['owner_id', 'project_id', 'part']
  },
  /** The current saved work of each repository of a project. */
  saved_work: {
    columns: {
      owner_id: col.string(191, { notNull: true }),
      project_id: col.string(191, { notNull: true }),
      folder: col.string(191, { notNull: true }),
      remote_url: col.text({ notNull: true }),
      branch: col.string(191, { notNull: true }),
      head: col.string(191, { notNull: true }),
      bundle_part: col.string(191, { notNull: true }),
      files_part: col.string(191, { notNull: true }),
      saved_at: col.bigint({ notNull: true })
    },
    primaryKey: ['owner_id', 'project_id', 'folder']
  }
});
