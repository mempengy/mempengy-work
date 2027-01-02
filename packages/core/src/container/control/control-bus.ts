// Unified inter-node bus for active-active HA control-plane replicas.
// Consolidates the two irreducible cross-node paths (to-container RPC/notices and to-windows event fan-out)
// behind one swappable interface backed today by PostgreSQL LISTEN/NOTIFY + overflow table.
import { Cluster, OverflowChannel, type ClusterOptions } from '../../cluster';
import type { AppDb } from '../../domains';
import type { Notifications } from '../../storage';

/** Raw string pub/sub channel used for cross-replica window event fan-out. */
export interface BusChannel {
  publish(text: string): void;
  subscribe(listener: (text: string) => void): () => void;
}

/**
 * Single inter-node transport for a control-plane replica:
 * - `cluster`: node-addressed container RPCs (`call`/`serve`) and broadcast notices (`publishNotice`/`onNotice`).
 * - `windowEvents`: fan-out channel for live window events (`pengy_bus`).
 */
export interface ControlBus {
  readonly nodeId: string;
  readonly cluster: Cluster | undefined;
  readonly windowEvents: BusChannel;
  close(): Promise<void>;
}

const WINDOW_BUS_CHANNEL = 'pengy_bus';

/** Single-replica in-process `ControlBus` for SQLite deployments without PostgreSQL LISTEN/NOTIFY. */
export function createLocalControlBus(nodeId: string): ControlBus {
  const listeners = new Set<(text: string) => void>();
  const windowEvents: BusChannel = {
    publish(text) {
      for (const listener of listeners) {
        listener(text);
      }
    },
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    }
  };

  return {
    nodeId,
    cluster: undefined,
    windowEvents,
    async close() {
      listeners.clear();
    }
  };
}

/** Creates a PostgreSQL-backed `ControlBus` over one shared `AppDb` pool and one `Notifications` listener. */
export function createPostgresControlBus(appDb: AppDb, notifications: Notifications, options: ClusterOptions): ControlBus {
  const cluster = new Cluster(appDb, notifications, options);
  const windowEvents = new OverflowChannel(appDb, notifications, WINDOW_BUS_CHANNEL, options.onFailure);

  return {
    nodeId: options.nodeId,
    cluster,
    windowEvents,
    async close() {
      await cluster.close();
      await notifications.close();
    }
  };
}
