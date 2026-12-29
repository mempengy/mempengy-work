import { col, defineSchema } from '../../storage';

/** Each user's one container, when the server runs the agent in containers (docs/container-contract.md). */
export const schema = defineSchema({
  /**
   * Who may be a user's container. `epoch` goes up each time one is started, and everything a container with a lower one asks is
   * refused. A write holds this row for the length of its transaction, so a container cannot be replaced in the middle of one.
   */
  container_leases: {
    columns: {
      owner_id: col.string(191, { primaryKey: true }),
      epoch: col.bigint({ notNull: true }),
      /** `starting` (a container was asked for), `joined`, `ready` or `ended`. */
      state: col.string(32, { notNull: true }),
      /** The control-plane server that holds the container, and the address the container reaches it at. */
      server_id: col.string(191, { notNull: true }),
      server_url: col.text({ notNull: true }),
      container_id: col.string(191, { notNull: true }),
      /** The last sign of life, in ms since 1970. */
      last_seen_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'container_leases_seen', columns: ['state', 'last_seen_at'] }]
  },
  /** One-use tokens a new container joins with, kept as hashes. */
  container_join_tokens: {
    columns: {
      token_hash: col.string(64, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true }),
      epoch: col.bigint({ notNull: true }),
      expires_at: col.bigint({ notNull: true })
    }
  },
  /** What a container signs its requests with, kept as hashes. One of an old epoch is kept a while, so it hears that it was replaced. */
  container_credentials: {
    columns: {
      credential_hash: col.string(64, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true }),
      epoch: col.bigint({ notNull: true }),
      container_id: col.string(191, { notNull: true }),
      created_at: col.bigint({ notNull: true })
    }
  },
  /** The writes a container made, so that one sent again is answered and not done again. */
  container_writes: {
    columns: {
      owner_id: col.string(191, { notNull: true }),
      write_id: col.string(64, { notNull: true }),
      epoch: col.bigint({ notNull: true }),
      /** The request, hashed: the same ID with another request is refused. */
      request_hash: col.string(64, { notNull: true }),
      answer: col.text({ notNull: true }),
      created_at: col.bigint({ notNull: true })
    },
    primaryKey: ['owner_id', 'write_id'],
    indexes: [{ name: 'container_writes_created', columns: ['created_at'] }]
  }
});
