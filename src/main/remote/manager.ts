import type { EventChannel,ThreadRow,WorkspaceTree } from '../../shared/ipc';
import type { Place, PlaceLibrary } from '../../shared/places';
import { scopeThread, scopeWorkspaceTree } from '../../shared/place-library';
import type { RemoteHosts } from './hosts';
import { RemoteTransport } from './transport';

/** Owns remote connections in the main process, keeping credentials out of windows. */
export class RemoteManager {
  private readonly connections = new Map<string, RemoteTransport>();

  constructor(
    private readonly hosts: RemoteHosts,
    private readonly onEvent: (placeId: string, channel: EventChannel, payload: unknown) => void,
    private readonly onStatus: (placeId: string, status: 'connected' | 'disconnected' | 'sign-in-required') => void
  ) {}

  list(): Place[] {
    return this.hosts.list();
  }

  async libraries(): Promise<PlaceLibrary[]> {
    return Promise.all(
      this.hosts.list().map(async (host): Promise<PlaceLibrary> => {
        try {
          const [tree, threads] = await Promise.all([
            this.invoke(host.id, 'workspaces:list', []) as Promise<WorkspaceTree>,
            this.invoke(host.id, 'threads:list', []) as Promise<ThreadRow[]>
          ]);

          return { placeId: host.id, tree: scopeWorkspaceTree(host.id, tree), threads: threads.map((thread) => scopeThread(host.id, thread)) };
        } catch {
          return { placeId: host.id, error: 'Cloud is unavailable' };
        }
      })
    );
  }

  async invoke(id: string, channel: string, args: unknown[]): Promise<unknown> {
    const host = this.hosts.list().find((candidate) => candidate.id === id);
    if (!host) {
      throw new Error('Unknown cloud');
    }

    let connection = this.connections.get(id);
    if (!connection) {
      connection = new RemoteTransport(
        host.url,
        () => this.hosts.credential(id),
        (status) => this.onStatus(id, status),
        (event, payload) => this.onEvent(id, event, payload)
      );
      this.connections.set(id, connection);
      void connection.connect().catch(() => undefined);
    }

    return connection.invoke(channel, ...args);
  }

  async remove(id: string): Promise<void> {
    const host = this.hosts.list().find((candidate) => candidate.id === id);
    const connection = this.connections.get(id) ?? (host ? new RemoteTransport(host.url, () => this.hosts.credential(id)) : undefined);
    await connection?.signOut().catch(() => undefined);
    connection?.close();
    this.connections.delete(id);
    this.hosts.remove(id);
  }

  reconnect(id: string): void {
    this.connections.get(id)?.close();
    this.connections.delete(id);
  }

  close(): void {
    for (const connection of this.connections.values()) {
      connection.close();
    }

    this.connections.clear();
  }
}
