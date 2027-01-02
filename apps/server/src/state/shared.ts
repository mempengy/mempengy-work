import { OverflowChannel } from '@mempengy/core/cluster';
import type { AppDb } from '@mempengy/core/domains';
import type { Notifications } from '@mempengy/core/storage';
import { runUnscoped } from '@mempengy/core/ownership';
import type { SharedCache } from '@mempengy/hub-sdk/authenticator';
import type { LoginAttempt, LoginStateStore } from '../hub/login-state';
import type { BusEnvelope, EventBus } from './event-bus';
import type { PairingEntry, PairingStore } from './pairing-store';
import type { SessionRecord, SessionStore } from './session-store';

/** Web sessions in the database, so a session made on one server process is valid on every one. */
export class DatabaseSessionStore implements SessionStore {
  constructor(private readonly db: AppDb) {}

  async put(sessionId: string, record: SessionRecord): Promise<void> {
    const values = { session_id: sessionId, record: JSON.stringify(record), expires_at: record.expiresAt };
    await runUnscoped(() =>
      this.db
        .insertInto('server_sessions')
        .values(values)
        .onConflict((conflict) => conflict.column('session_id').doUpdateSet({ record: values.record, expires_at: values.expires_at }))
        .execute()
    );
    // Sessions that ran out are removed now and then, so the table does not grow without end.
    if (Math.random() < 0.02) {
      await runUnscoped(() =>
        this.db
          .deleteFrom('server_sessions')
          .where('expires_at', '<', Date.now() - 86_400_000)
          .execute()
      );
    }
  }

  async get(sessionId: string): Promise<SessionRecord | undefined> {
    const row = await runUnscoped(() => this.db.selectFrom('server_sessions').select('record').where('session_id', '=', sessionId).executeTakeFirst());

    return row ? (JSON.parse(row.record) as SessionRecord) : undefined;
  }

  async delete(sessionId: string): Promise<SessionRecord | undefined> {
    const row = await runUnscoped(() => this.db.deleteFrom('server_sessions').where('session_id', '=', sessionId).returning('record').executeTakeFirst());

    return row ? (JSON.parse(row.record) as SessionRecord) : undefined;
  }
}

/** Pairing codes in the database. `take` is one DELETE that returns the row, so two processes taking one code never both get it. */
export class DatabasePairingStore implements PairingStore {
  constructor(private readonly db: AppDb) {}

  async add(code: string, entry: PairingEntry, options: { now: number; limit: number }): Promise<boolean> {
    return runUnscoped(() =>
      this.db.transaction().execute(async (transaction) => {
        await transaction.deleteFrom('server_pairing_codes').where('expires_at', '<=', options.now).execute();
        const live = await transaction.selectFrom('server_pairing_codes').select('code').execute();
        if (live.length >= options.limit) {
          return false;
        }

        await transaction
          .insertInto('server_pairing_codes')
          .values({ code, entry: JSON.stringify(entry), expires_at: entry.expiresAt })
          .execute();

        return true;
      })
    );
  }

  async take(code: string): Promise<PairingEntry | undefined> {
    const row = await runUnscoped(() => this.db.deleteFrom('server_pairing_codes').where('code', '=', code).returning('entry').executeTakeFirst());

    return row ? (JSON.parse(row.entry) as PairingEntry) : undefined;
  }
}

/** Redirect sign-in states in the database, so a callback landing on any replica finishes the login atomically and once. */
export class DatabaseLoginStateStore implements LoginStateStore {
  constructor(private readonly db: AppDb) {}

  async put(key: string, attempt: LoginAttempt): Promise<void> {
    const values = { state_key: key, attempt: JSON.stringify(attempt), expires_at: attempt.expiresAt };
    await runUnscoped(() =>
      this.db
        .insertInto('server_login_states')
        .values(values)
        .onConflict((conflict) => conflict.column('state_key').doUpdateSet({ attempt: values.attempt, expires_at: values.expires_at }))
        .execute()
    );
    if (Math.random() < 0.05) {
      await runUnscoped(() => this.db.deleteFrom('server_login_states').where('expires_at', '<=', Date.now()).execute());
    }
  }

  async take(key: string): Promise<LoginAttempt | undefined> {
    const row = await runUnscoped(() => this.db.deleteFrom('server_login_states').where('state_key', '=', key).returning('attempt').executeTakeFirst());

    return row ? (JSON.parse(row.attempt) as LoginAttempt) : undefined;
  }
}

/** Short-lived key-value cache in the database for authenticators (such as SAML replay caches) across replicas. */
export class DatabaseSharedCache implements SharedCache {
  constructor(
    private readonly db: AppDb,
    private readonly prefix = ''
  ) {}

  private scoped(key: string): string {
    return this.prefix ? `${this.prefix}:${key}` : key;
  }

  async get(key: string): Promise<string | null> {
    const row = await runUnscoped(() =>
      this.db.selectFrom('server_auth_cache').select(['value', 'expires_at']).where('cache_key', '=', this.scoped(key)).executeTakeFirst()
    );
    if (!row || Number(row.expires_at) <= Date.now()) {
      return null;
    }

    return row.value;
  }

  async set(key: string, value: string, ttlMs: number): Promise<void> {
    const expiresAt = Date.now() + Math.max(0, ttlMs);
    const cacheKey = this.scoped(key);
    await runUnscoped(() =>
      this.db
        .insertInto('server_auth_cache')
        .values({ cache_key: cacheKey, value, expires_at: expiresAt })
        .onConflict((conflict) => conflict.column('cache_key').doUpdateSet({ value, expires_at: expiresAt }))
        .execute()
    );
    if (Math.random() < 0.05) {
      await runUnscoped(() => this.db.deleteFrom('server_auth_cache').where('expires_at', '<=', Date.now()).execute());
    }
  }

  async delete(key: string): Promise<string | null> {
    const row = await runUnscoped(() =>
      this.db.deleteFrom('server_auth_cache').where('cache_key', '=', this.scoped(key)).returning('value').executeTakeFirst()
    );

    return row ? row.value : null;
  }
}

const BUS_CHANNEL = 'pengy_bus';

/**
 * The event bus on `LISTEN` and `NOTIFY`, through a channel that takes messages of any length and delivers them in publish order.
 */
export class DatabaseEventBus implements EventBus {
  private readonly channel: OverflowChannel;

  constructor(db: AppDb, notifications: Notifications, onFailure: (failure: Error) => void = () => undefined) {
    this.channel = new OverflowChannel(db, notifications, BUS_CHANNEL, onFailure);
  }

  publish(envelope: BusEnvelope): void {
    this.channel.publish(JSON.stringify(envelope));
  }

  subscribe(listener: (envelope: BusEnvelope) => void): () => void {
    return this.channel.subscribe((text) => listener(JSON.parse(text) as BusEnvelope));
  }
}
