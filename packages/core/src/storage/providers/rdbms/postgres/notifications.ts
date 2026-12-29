import { Kysely, sql, type Dialect } from 'kysely';
import type { Client } from 'pg';
import type { Notifications } from '../../../contracts/rdbms';
import { runUnscoped } from '../../../../ownership';

const CHANNEL = /^[a-z_][a-z0-9_]{0,62}$/;
const RECONNECT_FIRST_MS = 1000;
const RECONNECT_LIMIT_MS = 15_000;

/**
 * `LISTEN` and `NOTIFY` on one database. Listening takes a connection of its own, kept open outside the pool: a pooler in transaction
 * mode would hand it back between statements and the subscription would be lost, so point this at the database directly (or a session
 * pooler). A dropped connection is made again with a growing wait, and every channel is listened to again; messages sent while it was
 * down are not replayed, so a listener that needs every one reads what changed from the tables, as the bus does.
 */
export class PostgresNotifications implements Notifications {
  /** Postgres allows 8000 bytes; some room is left for the channel's own framing. */
  readonly maxPayloadBytes = 7000;
  private readonly listeners = new Map<string, Set<(payload: string) => void>>();
  private client: Client | null = null;
  private isClosed = false;
  private isConnecting = false;
  private nextWaitMs = RECONNECT_FIRST_MS;
  private reconnect: NodeJS.Timeout | null = null;
  private publisher?: Kysely<unknown>;

  constructor(
    private readonly url: string,
    private readonly makeDialect: () => Dialect
  ) {}

  async publish(channel: string, payload: string): Promise<void> {
    this.assertChannel(channel);
    if (Buffer.byteLength(payload) > this.maxPayloadBytes) {
      throw new Error(`A notification is at most ${this.maxPayloadBytes} bytes.`);
    }

    this.publisher ??= new Kysely<unknown>({ dialect: this.makeDialect() });
    const publisher = this.publisher;
    // A message between servers touches no table, and may be sent by work that has no user.
    await runUnscoped(() => sql`SELECT pg_notify(${channel}, ${payload})`.execute(publisher));
  }

  subscribe(channel: string, listener: (payload: string) => void): () => void {
    this.assertChannel(channel);
    const set = this.listeners.get(channel) ?? new Set();
    const isFirst = set.size === 0;
    set.add(listener);
    this.listeners.set(channel, set);
    if (!this.client) {
      void this.connect();
    } else if (isFirst) {
      void this.client.query(`LISTEN ${channel}`).catch(() => undefined);
    }

    return () => {
      set.delete(listener);
    };
  }

  private assertChannel(channel: string): void {
    if (!CHANNEL.test(channel)) {
      throw new Error('A channel is lowercase letters, digits and underscores.');
    }
  }

  private async connect(): Promise<void> {
    if (this.isClosed || this.client || this.isConnecting) {
      return;
    }

    // Subscriptions made together all ask for a connection: only the first makes one.
    this.isConnecting = true;
    const { Client: PgClient } = await import('pg');
    const client = new PgClient({ connectionString: this.url });
    this.client = client;
    this.isConnecting = false;
    const lost = () => {
      if (this.client === client) {
        this.client = null;
        this.scheduleReconnect();
      }
    };

    client.on('error', lost);
    client.on('end', lost);
    client.on('notification', (message) => {
      for (const listener of this.listeners.get(message.channel) ?? []) {
        try {
          listener(message.payload ?? '');
        } catch {
          // One listener's failure is not the others'.
        }
      }
    });
    try {
      await client.connect();
      // Listening must not keep a process alive that has nothing else to do.
      (client as unknown as { connection?: { stream?: { unref?: () => void } } }).connection?.stream?.unref?.();
      for (const channel of this.listeners.keys()) {
        await client.query(`LISTEN ${channel}`);
      }

      this.nextWaitMs = RECONNECT_FIRST_MS;
    } catch {
      client.removeAllListeners();
      client.on('error', () => undefined);
      void client.end().catch(() => undefined);
      if (this.client === client) {
        this.client = null;
        this.scheduleReconnect();
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.isClosed || this.reconnect) {
      return;
    }

    this.reconnect = setTimeout(() => {
      this.reconnect = null;
      void this.connect();
    }, this.nextWaitMs);
    this.reconnect.unref();
    this.nextWaitMs = Math.min(this.nextWaitMs * 2, RECONNECT_LIMIT_MS);
  }

  async close(): Promise<void> {
    this.isClosed = true;
    if (this.reconnect) {
      clearTimeout(this.reconnect);
    }

    const client = this.client;
    this.client = null;
    await client?.end().catch(() => undefined);
    await this.publisher?.destroy();
  }
}
