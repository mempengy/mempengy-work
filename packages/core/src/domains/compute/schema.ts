import { col, defineSchema } from '../../storage';

export const schema = defineSchema({
  /** The compute runtimes a user has joined to the server. The secret is kept only as a hash; the credential is shown once, when issued. */
  compute_runtimes: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      /** The workspace this runtime serves, or empty for all of the owner's workspaces. */
      workspace_id: col.string(191, { notNull: true, default: '' }),
      label: col.string(191, { notNull: true }),
      secret_hash: col.string(64, { notNull: true }),
      created_at: col.bigint({ notNull: true }),
      last_seen_at: col.bigint()
    },
    indexes: [{ name: 'compute_runtimes_owner', columns: ['owner_id'] }]
  },
  /**
   * What a person gives a computer to join: single-use and short-lived. Redeeming one makes the runtime and its long-lived credential,
   * so the long-lived secret never has to be typed into a command line. Only a hash of the secret is kept.
   */
  compute_join_tokens: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      workspace_id: col.string(191, { notNull: true, default: '' }),
      label: col.string(191, { notNull: true }),
      secret_hash: col.string(64, { notNull: true }),
      expires_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'compute_join_tokens_owner', columns: ['owner_id'] }]
  }
});
