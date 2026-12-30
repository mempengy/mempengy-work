import { col, defineSchema } from '../../storage';

/** What the server processes of one deployment share. None of it belongs to one user's rows; each is reached by the server itself. */
export const schema = defineSchema({
  /** A signed-in browser or desktop session, whichever server process the person reaches. `record` is the session as JSON, its secrets already sealed. */
  server_sessions: {
    columns: {
      session_id: col.string(191, { primaryKey: true }),
      record: col.text({ notNull: true }),
      expires_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'server_sessions_expiry', columns: ['expires_at'] }]
  },
  /** A short-lived, single-use pairing code. */
  server_pairing_codes: {
    columns: {
      code: col.string(191, { primaryKey: true }),
      entry: col.text({ notNull: true }),
      expires_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'server_pairing_expiry', columns: ['expires_at'] }]
  },
  /** A message too long for a notification: the notification names the row. Rows are removed after a minute. */
  server_bus_overflow: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      payload: col.text({ notNull: true }),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'server_bus_overflow_created', columns: ['created_at'] }]
  },
  /** Single-use redirect sign-in attempts shared across replicas between `begin` and `complete`. */
  server_login_states: {
    columns: {
      state_key: col.string(191, { primaryKey: true }),
      attempt: col.text({ notNull: true }),
      expires_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'server_login_states_expiry', columns: ['expires_at'] }]
  },
  /** Short-lived shared cache entries for authenticators (such as SAML replay protection) across replicas. */
  server_auth_cache: {
    columns: {
      cache_key: col.string(191, { primaryKey: true }),
      value: col.text({ notNull: true }),
      expires_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'server_auth_cache_expiry', columns: ['expires_at'] }]
  }
});
