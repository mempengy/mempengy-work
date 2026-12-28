import { openAppDatabase } from '@mempengy/core/domains';
import { storageRegistry } from '@mempengy/core/storage';
import { InMemoryEventBus, type EventBus } from './event-bus';
import { DatabaseEventBus, DatabasePairingStore, DatabaseSessionStore } from './shared';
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
}

/** Single-replica state: everything in this process. */
export function createInMemoryState(): ServerState {
  return { sessions: new InMemorySessionStore(), pairing: new InMemoryPairingStore(), bus: new InMemoryEventBus() };
}

/**
 * State that every server process shares, kept in the database: sessions, pairing codes and the event bus. Only for a database that can
 * carry messages between processes (Postgres); any other database is one process's own, and gets the in-memory state. A lent key is in
 * none of it: it travels with each message and lives in memory with its turn, so a run that needs one runs where the key is.
 */
export async function createDatabaseState(
  databaseUrl: string | undefined,
  onFailure: (failure: Error) => void
): Promise<{ state: ServerState; close: () => Promise<void> }> {
  const inMemory = { state: createInMemoryState(), close: async () => undefined };
  if (!databaseUrl) {
    return inMemory;
  }

  const backend = await storageRegistry.openDatabase(databaseUrl);
  if (!backend.notifications) {
    return inMemory;
  }

  const db = await openAppDatabase(backend);
  const notifications = backend.notifications;

  return {
    state: {
      sessions: new DatabaseSessionStore(db),
      pairing: new DatabasePairingStore(db),
      bus: new DatabaseEventBus(db, notifications, onFailure)
    },
    close: async () => {
      await notifications.close();
      await db.destroy();
    }
  };
}
