import { randomUUID } from 'node:crypto';
import { currentAudience, runAsOwner } from '@mempengy/core/ownership';
import { EventHub } from '@mempengy/core/platform/types';
import type { EventChannel, IpcEvents } from '@mempengy/shared/ipc';

/** A message for clients that may be connected to another replica. */
export type BusMessage =
  | { kind: 'push'; clientId: string; channel: EventChannel; payload: unknown }
  | { kind: 'broadcast'; channel: EventChannel; payload: unknown }
  | { kind: 'broadcastExcept'; excludedId: string; channel: EventChannel; payload: unknown };

export interface BusEnvelope {
  /** The replica that published it, so it can skip its own messages. */
  origin: string;
  /** The user whose work sent it: the other replicas deliver to that user's clients only. */
  ownerId?: string;
  message: BusMessage;
}

/**
 * Carries events between replicas. Each replica delivers to its own WebSocket clients and publishes here so the others can do the same.
 * The in-memory bus connects only the hubs created from it, which on one replica means nothing is delivered twice.
 * A shared implementation (Postgres `LISTEN/NOTIFY` or Redis) fans out across replicas.
 */
export interface EventBus {
  publish(envelope: BusEnvelope): void;
  /** Returns an unsubscribe function. */
  subscribe(listener: (envelope: BusEnvelope) => void): () => void;
}

export class InMemoryEventBus implements EventBus {
  private readonly listeners = new Set<(envelope: BusEnvelope) => void>();

  publish(envelope: BusEnvelope): void {
    for (const listener of this.listeners) {
      listener(envelope);
    }
  }

  subscribe(listener: (envelope: BusEnvelope) => void): () => void {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  }
}

/**
 * An `EventHub` that also publishes every push to an `EventBus` and delivers what other replicas publish.
 * Return values count local deliveries only, as before. A remote client's `push` reports false, since this replica cannot know.
 */
export class BusEventHub extends EventHub {
  private readonly replicaId = randomUUID();
  private readonly unsubscribe: () => void;

  constructor(private readonly bus: EventBus) {
    super();
    this.unsubscribe = bus.subscribe(({ origin, ownerId, message }) => {
      if (origin === this.replicaId) {
        return;
      }

      const deliver = () => {
        if (message.kind === 'push') {
          super.push(message.clientId, message.channel, message.payload as IpcEvents[typeof message.channel]);
        } else if (message.kind === 'broadcast') {
          super.broadcast(message.channel, message.payload as IpcEvents[typeof message.channel]);
        } else {
          super.broadcastExcept(message.excludedId, message.channel, message.payload as IpcEvents[typeof message.channel]);
        }
      };

      // It arrives from the bus with nobody acting.
      if (ownerId === undefined) {
        deliver();
      } else {
        runAsOwner(ownerId, deliver);
      }
    });
  }

  private publish(message: BusMessage): void {
    this.bus.publish({ origin: this.replicaId, ownerId: currentAudience()?.ownerId, message });
  }

  override push<Channel extends EventChannel>(clientId: string, channel: Channel, payload: IpcEvents[Channel]): boolean {
    const delivered = super.push(clientId, channel, payload);
    if (!delivered) {
      this.publish({ kind: 'push', clientId, channel, payload });
    }

    return delivered;
  }

  override broadcast<Channel extends EventChannel>(channel: Channel, payload: IpcEvents[Channel]): number {
    const delivered = super.broadcast(channel, payload);
    this.publish({ kind: 'broadcast', channel, payload });

    return delivered;
  }

  override broadcastExcept<Channel extends EventChannel>(excludedId: string, channel: Channel, payload: IpcEvents[Channel]): number {
    const delivered = super.broadcastExcept(excludedId, channel, payload);
    this.publish({ kind: 'broadcastExcept', excludedId, channel, payload });

    return delivered;
  }

  /** Stops listening to the bus. */
  dispose(): void {
    this.unsubscribe();
  }
}
