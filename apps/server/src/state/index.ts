import type { BusChannel } from '@mempengy/core/container/control/control-bus';
import type { AppDb } from '@mempengy/core/domains';
import type { SharedCache } from '@mempengy/hub-sdk/authenticator';
import type { LoginStateStore } from '../hub/login-state';
import { InMemoryEventBus, type EventBus } from './event-bus';
import { DatabaseLoginStateStore, DatabasePairingStore, DatabaseSessionStore, DatabaseSharedCache } from './shared';
import { InMemoryPairingStore, type PairingStore } from './pairing-store';
import { InMemorySessionStore, type SessionStore } from './session-store';

export * from './session-store';
export * from './pairing-store';
export * from './event-bus';
export * from './shared';

/** The pieces of state that must leave the process before the Control Plane can run as several replicas. */
export interface ServerState {
  sessions: SessionStore;
  pairing: PairingStore;
  bus: EventBus;
  loginState?: LoginStateStore;
  cacheFor?: (authenticatorId: string) => SharedCache;
}

/** Single-replica state: everything in this process. */
export function createInMemoryState(): ServerState {
  return { sessions: new InMemorySessionStore(), pairing: new InMemoryPairingStore(), bus: new InMemoryEventBus() };
}

/** Builds shared server state over an already-open database pool and `ControlBus` window channel. */
export function createSharedStateFromBus(db: AppDb, windowEvents: BusChannel): ServerState {
  return {
    sessions: new DatabaseSessionStore(db),
    pairing: new DatabasePairingStore(db),
    loginState: new DatabaseLoginStateStore(db),
    cacheFor: (authenticatorId) => new DatabaseSharedCache(db, `auth:${authenticatorId}`),
    bus: {
      publish: (envelope) => windowEvents.publish(JSON.stringify(envelope)),
      subscribe: (listener) => windowEvents.subscribe((text) => listener(JSON.parse(text)))
    }
  };
}
