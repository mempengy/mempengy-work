import { col, defineSchema } from '../../storage';

/** What a server keeps for each user besides their chats: settings, connectors, skills and plugins (docs/user-files.md). */
export const schema = defineSchema({
  /** A small file of the user's: `settings.json`, `mcp.json`. */
  user_texts: {
    columns: {
      owner_id: col.string(191, { notNull: true }),
      name: col.string(300, { notNull: true }),
      content: col.text({ notNull: true }),
      /** Goes up by one with each save, so that a save made from an older copy is seen and joined instead of written over. */
      revision: col.bigint({ notNull: true }),
      updated_at: col.bigint({ notNull: true })
    },
    primaryKey: ['owner_id', 'name']
  },
  /** A folder of the user's, such as one skill. Its files are one archive in the blob store, never changed: a new version is a new blob. */
  user_folders: {
    columns: {
      owner_id: col.string(191, { notNull: true }),
      name: col.string(300, { notNull: true }),
      /** The SHA-256 of the archive. A server checks what it downloads against it. */
      fingerprint: col.string(64, { notNull: true }),
      blob_key: col.string(191, { notNull: true }),
      size: col.bigint({ notNull: true }),
      updated_at: col.bigint({ notNull: true })
    },
    primaryKey: ['owner_id', 'name']
  }
});
