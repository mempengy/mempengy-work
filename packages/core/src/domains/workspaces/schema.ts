import { col, defineSchema } from '../../storage';

export const schema = defineSchema({
  workspaces: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      name: col.text({ notNull: true }),
      created_at: col.bigint({ notNull: true })
    }
  },

  projects: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      workspace_id: col.string(191, { notNull: true, references: { table: 'workspaces', column: 'id', onDelete: 'cascade' } }),
      name: col.text({ notNull: true }),
      instructions: col.text({ notNull: true, default: '' }),
      folder_path: col.text(),
      // Where the project is cloned from, for a container that has none of its files yet.
      remote_url: col.text(),
      extra_folders: col.json({ notNull: true, default: '[]' }),
      mode: col.string(64, { notNull: true, default: 'work' }),
      allowed_commands: col.json({ notNull: true, default: '[]' }),
      created_at: col.bigint({ notNull: true })
    }
  }
});
