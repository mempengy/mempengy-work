import { setTimeout as delay } from 'node:timers/promises';
import type { EventChannel, IpcEvents, ThreadRow, TunnelInfo, WorkspaceTree } from '@mempengy/shared/ipc';
import type { HostDiscovery } from '@mempengy/shared/transport';
import type { Place, PlaceLibrary } from '@mempengy/shared/places';
import type { AccountIdentity } from '@mempengy/shared/account-identity';
import { decodePlaceId } from '@mempengy/shared/place-id';
import { scopeThread, scopeWorkspaceTree } from '@mempengy/shared/place-library';
import type { RemoteHosts } from './hosts';
import { RemoteTransport } from './transport';
import { PortTunnelManager } from './tunnels';
import { RemoteClientBridge, type RegisteredBridgeFeature } from './client-bridge';
import type { DesktopClientBridgeHost } from '../contrib-host/types';
import { routingOf } from '@mempengy/shared/place-rpc';
import { discoverRemoteHost } from './pair';
import { remoteArguments, remoteResult, scopeRemoteEvent } from './scoped-rpc';
import type { ModelLend } from '@mempengy/shared/model-lend';
import { KeyLender, type LocalKey } from './key-lender';
import { createLentSourceProviders, lentFetch } from '../agent/providers/lent';

/** The calls whose answer is the cloud's settings, where the model the person chose from a lent key has to show. */
const SETTINGS_CHANNELS: ReadonlySet<string> = new Set([
  'settings:get',
  'settings:update',
  'settings:setVariant',
  'settings:selectModelVariant',
  'projects:activate'
]);

/** Owns remote connections in the main process, keeping credentials out of windows. */
export class RemoteManager {
  private readonly connections = new Map<string, RemoteTransport>();
  private readonly bridges = new Map<string, RemoteClientBridge>();
  private readonly identities = new Map<string, AccountIdentity>();
  private readonly pendingIdentities = new Set<string>();
  private bridgeHandlers: readonly RegisteredBridgeFeature[] = [];
  private readonly keyLender: KeyLender;
  private readonly tunnels: PortTunnelManager;
  private onTunnelsChanged: (tunnels: TunnelInfo[]) => void = () => undefined;
  private onPlacesChanged: () => void = () => undefined;
  private localKeys: (providerId: string) => LocalKey | undefined = () => undefined;

  constructor(
    private readonly hosts: RemoteHosts,
    private readonly onEvent: (placeId: string, channel: EventChannel, payload: unknown) => void,
    private readonly onStatus: (placeId: string, status: 'connected' | 'disconnected' | 'sign-in-required') => void,
    private readonly onOpenExternal: (url: string) => void = () => undefined
  ) {
    this.keyLender = new KeyLender((providerId) => this.localKeys(providerId));
    this.tunnels = new PortTunnelManager({
      openSocket: (placeId, threadId, port) => this.ensureConnection(placeId).openTunnelSocket(threadId, port),
      onChanged: (tunnels) => this.onTunnelsChanged(tunnels)
    });
  }

  /** Registers Desktop-side feature handlers exposed over `/api/client-bridge` for opted-in clouds. */
  registerBridgeHandlers(handlers: readonly RegisteredBridgeFeature[]): void {
    this.bridgeHandlers = handlers;
    const host: DesktopClientBridgeHost = {
      openTunnel: async (scopedThreadId, remotePort) => {
        const info = await this.openTunnel(scopedThreadId, remotePort);

        return { localPort: info.localPort, url: info.url };
      },
      stopRemoteRun: async (scopedThreadId) => {
        const parsed = decodePlaceId(scopedThreadId);
        if (!parsed) {
          return;
        }

        await this.invokeScoped(parsed.placeId, 'agent:stop', [scopedThreadId]);
      },
      isAllowedForThread: (scopedThreadId, capability) => this.isBridgeAllowedForThread(scopedThreadId, capability),
      syncCapabilities: () => {
        for (const place of this.hosts.list()) {
          this.syncBridgeForPlace(place.id);
        }
      }
    };
    for (const entry of handlers) {
      entry.bridge.attachHost?.(host);
    }

    for (const place of this.hosts.list()) {
      this.syncBridgeForPlace(place.id);
    }
  }

  getBridgeCapabilities(placeId: string): string[] {
    const host = this.hosts.list().find((candidate) => candidate.id === placeId);

    return host?.bridgeCapabilities ? [...host.bridgeCapabilities] : [];
  }

  setBridgeCapabilities(placeId: string, capabilities: string[]): string[] {
    const previous = new Set(this.getBridgeCapabilities(placeId));
    const next = this.hosts.setBridgeCapabilities(placeId, capabilities);
    const nextSet = new Set(next);
    for (const entry of this.bridgeHandlers) {
      if (previous.has(entry.bridge.capability) && !nextSet.has(entry.bridge.capability)) {
        entry.bridge.onPlaceDisabled?.(placeId);
      }
    }

    this.syncBridgeForPlace(placeId);

    return next;
  }

  getThreadBridgeCapabilities(scopedThreadId: string): string[] {
    const parsed = decodePlaceId(scopedThreadId);
    if (!parsed) {
      return [];
    }

    return this.hosts.threadBridgeCapabilities(parsed.placeId)[parsed.id] ?? [];
  }

  setThreadBridgeCapabilities(scopedThreadId: string, capabilities: string[]): string[] {
    const parsed = decodePlaceId(scopedThreadId);
    if (!parsed) {
      throw new Error('Thread bridge capabilities apply only to remote cloud chats.');
    }

    const next = this.hosts.setThreadBridgeCapabilities(parsed.placeId, parsed.id, capabilities);
    this.syncBridgeForPlace(parsed.placeId);

    return next;
  }

  isBridgeAllowedForThread(scopedThreadId: string, capability: string): boolean {
    const parsed = decodePlaceId(scopedThreadId);
    if (!parsed) {
      return false;
    }

    const host = this.hosts.list().find((candidate) => candidate.id === parsed.placeId);
    if (!host || !host.capabilities.includes('clientBridge')) {
      return false;
    }

    if (!(host.bridgeCapabilities ?? []).includes(capability)) {
      return false;
    }

    const entry = this.bridgeHandlers.find((candidate) => candidate.bridge.capability === capability);
    if (entry?.bridge.isPerThread) {
      return (this.hosts.threadBridgeCapabilities(parsed.placeId)[parsed.id] ?? []).includes(capability);
    }

    return true;
  }

  private notifyRemoteInterrupt(scopedPayload: unknown): void {
    const delta = scopedPayload as { threadId?: string; item?: { kind?: string; event?: { type?: string; requests?: unknown[] } } } | undefined;
    if (!delta?.threadId || delta.item?.kind !== 'event' || delta.item.event?.type !== 'interrupt' || !Array.isArray(delta.item.event.requests)) {
      return;
    }

    for (const entry of this.bridgeHandlers) {
      entry.bridge.onRemoteInterrupt?.(delta.threadId, delta.item.event.requests);
    }
  }

  private syncBridgeForPlace(placeId: string): void {
    const host = this.hosts.list().find((candidate) => candidate.id === placeId);
    const opted = host?.bridgeCapabilities ?? [];
    const shouldConnect = Boolean(host && host.capabilities.includes('clientBridge') && opted.length > 0 && this.bridgeHandlers.length > 0);
    const existing = this.bridges.get(placeId);
    if (!shouldConnect) {
      if (existing) {
        existing.close();
        this.bridges.delete(placeId);
      }

      return;
    }

    if (existing) {
      existing.syncCapabilities();

      return;
    }

    const bridge = new RemoteClientBridge({
      placeId,
      openSocket: () => this.ensureConnection(placeId).openClientBridgeSocket(),
      handlers: () => this.bridgeHandlers,
      optedCapabilities: () => this.getBridgeCapabilities(placeId),
      optedThreadCapabilities: () => this.hosts.threadBridgeCapabilities(placeId)
    });
    this.bridges.set(placeId, bridge);
    bridge.start();
  }

  /** Receives updates whenever Desktop loopback tunnels are opened or closed. */
  setOnTunnelsChanged(listener: (tunnels: TunnelInfo[]) => void): void {
    this.onTunnelsChanged = listener;
  }

  /** Receives updates whenever a cloud's in-memory account identity changes. */
  setOnPlacesChanged(listener: () => void): void {
    this.onPlacesChanged = listener;
  }

  listTunnels(): TunnelInfo[] {
    return this.tunnels.list();
  }

  async openTunnel(scopedThreadId: string, remotePort: number): Promise<TunnelInfo> {
    const parsed = decodePlaceId(scopedThreadId);
    if (!parsed) {
      throw new Error('Port tunneling is only needed for remote cloud chats.');
    }

    const host = this.hosts.list().find((candidate) => candidate.id === parsed.placeId);
    if (!host) {
      throw new Error('Unknown cloud');
    }

    if (!host.capabilities.includes('portTunnel')) {
      throw new Error('This cloud does not support port tunneling.');
    }

    return this.tunnels.open(parsed.placeId, scopedThreadId, parsed.id, remotePort);
  }

  closeTunnel(scopedThreadId: string, remotePort: number): void {
    const parsed = decodePlaceId(scopedThreadId);
    if (parsed) {
      this.tunnels.close(parsed.placeId, parsed.id, remotePort);
    }
  }

  /** Where a lent key is read from when it has to be lent again. Set by the app, which owns the local settings. */
  setLocalKeys(source: (providerId: string) => LocalKey | undefined): void {
    this.localKeys = source;
  }

  /** Shows the cloud the models of the provider the person lent a key to again: it forgets them when it restarts or the connection drops. */
  list(): Place[] {
    return this.hosts.list();
  }

  /**
   * Returns configured clouds immediately with any in-memory account identity, refreshing missing identities in the background
   * so an unreachable cloud never blocks the desktop UI from listing clouds or working locally.
   */
  async listWithIdentity(): Promise<Place[]> {
    return this.list().map((place) => {
      this.ensureConnection(place.id);
      const identity = this.identities.get(place.id);
      if (!identity) {
        this.refreshIdentity(place.id);
      }

      return { ...place, displayName: identity?.name, account: identity };
    });
  }

  private refreshIdentity(id: string): void {
    if (this.pendingIdentities.has(id)) {
      return;
    }

    const connection = this.ensureConnection(id);
    this.pendingIdentities.add(id);
    void connection
      .account()
      .then((account) => {
        if (this.connections.get(id) !== connection) {
          return;
        }

        const previous = this.identities.get(id);
        const hasChanged =
          previous?.name !== account?.name || previous?.email !== account?.email || previous?.username !== account?.username || previous?.id !== account?.id;
        if (account) {
          this.identities.set(id, account);
        } else {
          this.identities.delete(id);
        }

        if (hasChanged) {
          this.onPlacesChanged();
        }
      })
      .catch(() => undefined)
      .finally(() => {
        this.pendingIdentities.delete(id);
      });
  }

  /** Asks the server what it can do now and saves it, since an admin can turn a capability (BYOK, say) off after pairing. True when it changed; a server that is down keeps the saved list. */
  async refreshCapabilities(id: string, discover: (url: string) => Promise<HostDiscovery> = discoverRemoteHost): Promise<boolean> {
    const host = this.hosts.list().find((candidate) => candidate.id === id);
    if (!host) {
      return false;
    }

    try {
      const discovery = await discover(host.url);
      const isChanged = this.hosts.setCapabilities(id, discovery.capabilities);
      if (isChanged) {
        this.syncBridgeForPlace(id);
      }

      return isChanged;
    } catch {
      return false;
    }
  }

  saveConnection(url: string, discovery: HostDiscovery, credential: string): Place | undefined {
    const existing = this.list().find((place) => place.url === url);
    if (existing) {
      this.hosts.setCredential(existing.id, credential, discovery);
      this.reconnect(existing.id);
      this.ensureConnection(existing.id);

      return this.list().find((place) => place.id === existing.id) ?? existing;
    }

    this.hosts.add(url, discovery, credential);
    const added = this.list().find((place) => place.url === url);
    if (added) {
      this.ensureConnection(added.id);
      this.syncBridgeForPlace(added.id);
    }

    return added;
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
        (status) => {
          if (status === 'sign-in-required') {
            this.tunnels.closeForPlace(id);
            this.bridges.get(id)?.close();
            this.bridges.delete(id);
            this.identities.delete(id);
          } else if (status === 'connected') {
            this.syncBridgeForPlace(id);
            this.refreshIdentity(id);
          }

          this.onStatus(id, status);
        },
        (event, payload) => {
          // A page for the user to open is a command, not something to tell the windows.
          if (event === 'app:openExternal') {
            if (typeof payload === 'string' && payload.startsWith('https://')) {
              this.onOpenExternal(payload);
            }

            return;
          }

          if (event === 'jobs:event') {
            const job = (payload as IpcEvents['jobs:event'])?.job;
            if (job && job.status !== 'running' && job.port) {
              this.tunnels.close(id, job.threadId, job.port);
            }
          }

          const scopedPayload = scopeRemoteEvent(id, event, payload);
          if (event === 'chat:delta') {
            this.notifyRemoteInterrupt(scopedPayload);
          }

          this.onEvent(id, event, scopedPayload);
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

  async invoke(id: string, channel: string, args: unknown[], lend?: ModelLend): Promise<unknown> {
    const connection = this.ensureConnection(id);

    return connection.call(channel, args, lend);
  }

  /** `onChanged` hears what the call changed, so the caller can tell the other windows; the window that called already knows. */
  async invokeScoped(id: string, channel: string, args: unknown[], onChanged?: (change: 'library' | 'settings') => void): Promise<unknown> {
    const routing = routingOf(channel);
    // Only a channel that says it can reach a host may be sent to one.
    if (!routing || routing.destination === 'localOnly') {
      throw new Error('This action is unavailable for a remote cloud.');
    }

    const argumentsForHost = remoteArguments(id, channel, args);
    // The key goes with the call and is read just now, so a changed or removed key is what the cloud gets.
    const lend = routing.usesModel ? this.keyLender.lendFor(id) : undefined;
    if (channel === 'mcp:signin' || channel === 'providers:startDeviceAuth') {
      await this.ensureConnection(id).ensureSession();
    }

    if (channel === 'agent:resume' && typeof args[0] === 'string' && Array.isArray(args[1])) {
      for (const entry of this.bridgeHandlers) {
        entry.bridge.onRemoteResume?.(args[0], args[1]);
      }
    }

    const result = await this.invoke(id, channel, argumentsForHost, lend);
    this.noteChoice(id, channel, args);
    if (routing.changes) {
      onChanged?.(routing.changes);
    }

    const scoped = remoteResult(id, channel, result);

    return SETTINGS_CHANNELS.has(channel) ? this.keyLender.apply(id, scoped) : scoped;
  }

  /** Remembers a model the cloud accepted, since it keeps none from a lent key: it goes with each call that uses a model. */
  private noteChoice(id: string, channel: string, args: unknown[]): void {
    const patch = args[0] as Record<string, unknown> | undefined;
    if (channel === 'settings:update') {
      // Only a patch that names the active model changes the choice.
      if (patch && 'activeModel' in patch) {
        this.keyLender.noteSelection(id, patch.activeModel);
      }
    } else if (channel === 'settings:selectModelVariant') {
      this.keyLender.noteSelection(id, args[0], String(args[1] ?? ''));
    } else if (channel === 'settings:setVariant') {
      this.keyLender.noteVariant(id, args[0], String(args[1] ?? ''));
    }
  }

  /**
   * Lends a provider to a cloud: lists its models here, with the key on this computer, and shows them in this app's picker. The cloud is
   * told nothing: the key goes to it only with a message that uses a model.
   */
  async shareKey(id: string, providerId = 'openai') {
    const host = this.list().find((place) => place.id === id);
    if (!host?.capabilities.includes('byok')) {
      throw new Error('This cloud does not support personal API keys.');
    }

    const local = this.localKeys(providerId);
    const source = createLentSourceProviders().find((provider) => provider.meta.id === providerId);
    if (!local || !source) {
      throw new Error(source ? 'Connect this provider on your computer first.' : 'This provider cannot be shared yet.');
    }

    const models = await source
      .listModels({
        apiKey: local.key,
        fetch: lentFetch(
          providerId,
          () => local,
          () => new Error('No key')
        )
      })
      .catch(() => Promise.reject(new Error('Could not connect your API key. Check your settings.')));
    this.keyLender.noteOffered(id, source.meta, models);
  }

  async remove(id: string): Promise<void> {
    this.tunnels.closeForPlace(id);
    this.bridges.get(id)?.close();
    this.bridges.delete(id);
    for (const entry of this.bridgeHandlers) {
      entry.bridge.onPlaceDisabled?.(id);
    }

    const host = this.hosts.list().find((candidate) => candidate.id === id);
    const connection = this.connections.get(id) ?? (host ? new RemoteTransport(host.url, () => this.hosts.credential(id)) : undefined);
    await connection?.signOut().catch(() => undefined);
    connection?.close();
    this.connections.delete(id);
    this.identities.delete(id);
    this.pendingIdentities.delete(id);
    this.keyLender.forget(id);
    this.hosts.remove(id);
  }

  reconnect(id: string): void {
    this.tunnels.closeForPlace(id);
    this.bridges.get(id)?.close();
    this.bridges.delete(id);
    this.connections.get(id)?.close();
    this.connections.delete(id);
    this.identities.delete(id);
    this.pendingIdentities.delete(id);
    this.syncBridgeForPlace(id);
  }

  close(): void {
    this.tunnels.closeAll();
    for (const bridge of this.bridges.values()) {
      bridge.close();
    }

    this.bridges.clear();
    for (const connection of this.connections.values()) {
      connection.close();
    }

    this.connections.clear();
    this.identities.clear();
    this.pendingIdentities.clear();
  }
}
