import { InMemoryEventBus, type EventBus } from './event-bus';
import { InMemoryKeyStore, type KeyStore } from './key-store';
import { InMemoryPairingStore, type PairingStore } from './pairing-store';
import { InMemorySessionStore, type SessionStore } from './session-store';

export * from './session-store';
export * from './pairing-store';
export * from './key-store';
export * from './event-bus';

/** The four pieces of state that must leave the process before the Control Plane can run as several replicas. */
export interface ServerState<KeyEntry = unknown> {
  sessions: SessionStore;
  pairing: PairingStore;
  keys: KeyStore<KeyEntry>;
  bus: EventBus;
}

/** Single-replica state: everything in this process. */
export function createInMemoryState<KeyEntry = unknown>(): ServerState<KeyEntry> {
  return { sessions: new InMemorySessionStore(), pairing: new InMemoryPairingStore(), keys: new InMemoryKeyStore<KeyEntry>(), bus: new InMemoryEventBus() };
}
