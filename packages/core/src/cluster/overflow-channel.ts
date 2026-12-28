import { randomUUID } from 'node:crypto';
import type { AppDb } from '../domains';
import { runUnscoped } from '../ownership';
import type { Notifications } from '../storage';

const OVERFLOW_KEEP_MS = 60_000;

/**
 * A named channel between the processes on one database that takes messages of any length, delivered in the order they were published.
 * A message that fits in a notification goes as it is. A longer one is written to a table and the notification names the row, so what a
 * listener reads is the same either way. A listener hears its own process's messages too; those who must not filter by an origin.
 */
export class OverflowChannel {
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly db: AppDb,
    private readonly notifications: Notifications,
    private readonly name: string,
    private readonly onFailure: (failure: Error) => void = () => undefined
  ) {}

  /** Returns at once; messages leave in the order they were given. A failure goes to `onFailure`. */
  publish(text: string): void {
    this.queue = this.queue.then(() => this.send(text)).catch((failure: Error) => this.onFailure(failure));
  }

  /** Resolves when everything published so far has been sent. */
  flush(): Promise<void> {
    return this.queue;
  }

  private async send(text: string): Promise<void> {
    if (Buffer.byteLength(text) <= this.notifications.maxPayloadBytes) {
      await this.notifications.publish(this.name, text);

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
    await this.notifications.publish(this.name, JSON.stringify({ overflow: id }));
  }

  /** Returns how to stop. Each message is read in full before the next is delivered: a long one must not be overtaken. */
  subscribe(listener: (text: string) => void): () => void {
    let delivery: Promise<void> = Promise.resolve();

    return this.notifications.subscribe(this.name, (payload) => {
      delivery = delivery
        .then(() => this.read(payload))
        .then((text) => {
          if (text !== null) {
            listener(text);
          }
        })
        .catch((failure: Error) => this.onFailure(failure));
    });
  }

  private async read(payload: string): Promise<string | null> {
    // A short message could itself look like {"overflow": ...}, so the name is checked on the shape, which publishers never produce.
    const parsed = tryParse(payload);
    if (!parsed || typeof parsed !== 'object' || Object.keys(parsed).length !== 1 || typeof (parsed as { overflow?: unknown }).overflow !== 'string') {
      return payload;
    }

    const id = (parsed as { overflow: string }).overflow;
    const row = await runUnscoped(() => this.db.selectFrom('server_bus_overflow').select('payload').where('id', '=', id).executeTakeFirst());

    return row?.payload ?? null;
  }
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
