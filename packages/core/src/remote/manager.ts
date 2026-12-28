import { setTimeout as delay } from 'node:timers/promises';
import type { EventChannel, ThreadRow, WorkspaceTree } from '@mempengy/shared/ipc';
import type { HostDiscovery } from '@mempengy/shared/transport';
import type { Place, PlaceLibrary } from '@mempengy/shared/places';
import { scopeThread, scopeWorkspaceTree } from '@mempengy/shared/place-library';
import type { RemoteHosts } from './hosts';
import { RemoteTransport } from './transport';
import { routingOf } from '@mempengy/shared/place-rpc';
import { discoverRemoteHost } from './pair';
import { remoteArguments, remoteResult, scopeRemoteEvent } from './scoped-rpc';
import { KeyLender, type LocalKey } from './key-lender';

/** The calls that make the cloud use a model: a lent key must be fresh on the cloud before they go. */
const MODEL_CHANNELS: ReadonlySet<string> = new Set(['agent:send', 'agent:resume', 'agent:answer', 'agent:compact', 'agent:resumeLost']);

/** Owns remote connections in the main process, keeping credentials out of windows. */
export class RemoteManager {
  private readonly connections = new Map<string, RemoteTransport>();
  private readonly keyLender: KeyLender;
  private localKeys: (providerId: string) => LocalKey | undefined = () => undefined;

  constructor(
    private readonly hosts: RemoteHosts,
    private readonly onEvent: (placeId: string, channel: EventChannel, payload: unknown) => void,
    private readonly onStatus: (placeId: string, status: 'connected' | 'disconnected' | 'sign-in-required') => void,
    private readonly onOpenExternal: (url: string) => void = () => undefined
  ) {
    this.keyLender = new KeyLender(
      (id, key, providerId, kind) => this.shareKey(id, key, providerId, kind),
      (id, model) => this.invoke(id, 'settings:update', [{ activeModel: model }]),
      (providerId) => this.localKeys(providerId)
    );
  }

  /** Where a lent key is read from when it has to be lent again. Set by the app, which owns the local settings. */
  setLocalKeys(source: (providerId: string) => LocalKey | undefined): void {
    this.localKeys = source;
  }

  /** Lends a key again if the person lent one to this cloud, and tells the cloud which model they chose. */
  relendKey(id: string): Promise<void> {
    return this.keyLender.refresh(id);
  }

  list(): Place[] {
    return this.hosts.list();
  }

  /** Asks the server what it can do now and saves it, since an admin can turn a capability (BYOK, say) off after pairing. True when it changed; a server that is down keeps the saved list. */
  async refreshCapabilities(id: string, discover: (url: string) => Promise<HostDiscovery> = discoverRemoteHost): Promise<boolean> {
    const host = this.hosts.list().find((candidate) => candidate.id === id);
    if (!host) {
      return false;
    }

    try {
      const discovery = await discover(host.url);

      return this.hosts.setCapabilities(id, discovery.capabilities);
    } catch {
      return false;
    }
  }

  saveConnection(url: string, discovery: HostDiscovery, credential: string) {
    const existing = this.list().find((place) => place.url === url);
    if (existing) {
      this.hosts.setCredential(existing.id, credential, discovery);
      this.reconnect(existing.id);
      this.ensureConnection(existing.id);
    } else {
      this.hosts.add(url, discovery, credential);
      const added = this.list().find((place) => place.url === url);
      if (added) {
        this.ensureConnection(added.id);
      }
    }
  }

  private ensureConnection(id: string): RemoteTransport {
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
        (event, payload) => {
          // A page for the user to open is a command, not something to tell the windows.
          if (event === 'app:openExternal') {
            if (typeof payload === 'string' && payload.startsWith('https://')) {
              this.onOpenExternal(payload);
            }

            return;
          }

          this.onEvent(id, event, scopeRemoteEvent(id, event, payload));
        }
      );
      this.connections.set(id, connection);
      void connection.connect().catch(() => undefined);
    }

    return connection;
  }

  async libraries(): Promise<PlaceLibrary[]> {
    return Promise.all(this.hosts.list().map((host) => this.libraryOf(host.id)));
  }

  /** One cloud's library; a cloud that is slow or refuses answers with an error rather than failing the call. */
  async library(id: string): Promise<PlaceLibrary> {
    if (!this.hosts.list().some((host) => host.id === id)) {
      throw new Error('Unknown cloud');
    }

    return this.libraryOf(id);
  }

  private async libraryOf(id: string): Promise<PlaceLibrary> {
    try {
      const [tree, threads] = await Promise.race([
        Promise.all([this.invoke(id, 'workspaces:list', []) as Promise<WorkspaceTree>, this.invoke(id, 'threads:list', []) as Promise<ThreadRow[]>]),
        delay(5000, undefined, { ref: false }).then(() => {
          throw new Error('Cloud request timed out');
        })
      ]);

      return { placeId: id, tree: scopeWorkspaceTree(id, tree), threads: threads.map((thread) => scopeThread(id, thread)) };
    } catch {
      return { placeId: id, error: 'Cloud is unavailable' };
    }
  }

  async invoke(id: string, channel: string, args: unknown[]): Promise<unknown> {
    const connection = this.ensureConnection(id);

    return connection.invoke(channel, ...args);
  }

  /** `onChanged` hears what the call changed, so the caller can tell the other windows; the window that called already knows. */
  async invokeScoped(id: string, channel: string, args: unknown[], onChanged?: (change: 'library' | 'settings') => void): Promise<unknown> {
    const routing = routingOf(channel);
    // Only a channel that says it can reach a host may be sent to one.
    if (!routing || routing.destination === 'localOnly') {
      throw new Error('This action is unavailable for a remote cloud.');
    }

    const argumentsForHost = remoteArguments(id, channel, args);
    if (channel === 'settings:update') {
      this.keyLender.noteSelection(id, (args[0] as { activeModel?: unknown } | undefined)?.activeModel);
    } else if (channel === 'settings:selectModelVariant') {
      this.keyLender.noteSelection(id, args[0]);
    } else if (MODEL_CHANNELS.has(channel)) {
      await this.keyLender.refresh(id);
    }

    if (channel === 'mcp:signin' || channel === 'providers:startDeviceAuth') {
      await this.ensureConnection(id).ensureSession();
    }

    const result = await this.invoke(id, channel, argumentsForHost);
    if (routing.changes) {
      onChanged?.(routing.changes);
    }

    return remoteResult(id, channel, result);
  }

  async shareKey(id: string, key: string, providerId = 'openai', authKind: 'apiKey' | 'oauth' = 'apiKey') {
    const host = this.list().find((place) => place.id === id);
    if (!host?.capabilities.includes('byok')) {
      throw new Error('This cloud does not support personal API keys.');
    }

    const connection = this.ensureConnection(id);
    await connection.ensureSession();
    await connection.shareKey(key, providerId, authKind);
    this.keyLender.noteLent(id, providerId);
  }

  async remove(id: string): Promise<void> {
    const host = this.hosts.list().find((candidate) => candidate.id === id);
    const connection = this.connections.get(id) ?? (host ? new RemoteTransport(host.url, () => this.hosts.credential(id)) : undefined);
    await connection?.signOut().catch(() => undefined);
    connection?.close();
    this.connections.delete(id);
    this.keyLender.forget(id);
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
