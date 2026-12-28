import { randomUUID } from 'node:crypto';
import type { AppDb } from '@mempengy/core/domains';
import type { Notifications } from '@mempengy/core/storage';
import { runUnscoped } from '@mempengy/core/ownership';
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

const BUS_CHANNEL = 'pengy_bus';
const OVERFLOW_KEEP_MS = 60_000;

/**
 * The event bus on `LISTEN` and `NOTIFY`. A message that fits in a notification goes as it is. A longer one is written to a table and
 * the notification names the row, so what is read is the same either way. Messages leave in the order they were published.
 */
export class DatabaseEventBus implements EventBus {
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly db: AppDb,
    private readonly notifications: Notifications,
    private readonly onFailure: (failure: Error) => void = () => undefined
  ) {}

  publish(envelope: BusEnvelope): void {
    const text = JSON.stringify(envelope);
    this.queue = this.queue.then(() => this.send(text)).catch((failure: Error) => this.onFailure(failure));
  }

  private async send(text: string): Promise<void> {
    if (Buffer.byteLength(text) <= this.notifications.maxPayloadBytes) {
      await this.notifications.publish(BUS_CHANNEL, text);

      return;
    }

    const id = randomUUID();
    await runUnscoped(async () => {
      await this.db
        .deleteFrom('server_bus_overflow')
        .where('created_at', '<', Date.now() - OVERFLOW_KEEP_MS)
        .execute();
      await this.db.insertInto('server_bus_overflow').values({ id, payload: text, created_at: Date.now() }).execute();
    });
    await this.notifications.publish(BUS_CHANNEL, JSON.stringify({ overflow: id }));
  }

  subscribe(listener: (envelope: BusEnvelope) => void): () => void {
    // Each message is read before the next is delivered: a long one needs a trip to the table and must not be overtaken.
    let delivery: Promise<void> = Promise.resolve();

    return this.notifications.subscribe(BUS_CHANNEL, (payload) => {
      delivery = delivery
        .then(() => this.read(payload))
        .then((envelope) => {
          if (envelope) {
            listener(envelope);
          }
        })
        .catch((failure: Error) => this.onFailure(failure));
    });
  }

  private async read(payload: string): Promise<BusEnvelope | null> {
    const parsed = JSON.parse(payload) as BusEnvelope | { overflow: string };
    if (!('overflow' in parsed)) {
      return parsed;
    }

    const row = await runUnscoped(() => this.db.selectFrom('server_bus_overflow').select('payload').where('id', '=', parsed.overflow).executeTakeFirst());

    return row ? (JSON.parse(row.payload) as BusEnvelope) : null;
  }
}
