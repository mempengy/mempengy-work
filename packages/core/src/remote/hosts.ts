import { randomUUID } from 'node:crypto';
import { readJson, writeJson } from '../json-file';
import type { SecretStore } from '../settings/secrets';
import type { HostDiscovery } from '@mempengy/shared/transport';
import type { HostCapability, Place } from '@mempengy/shared/places';

/** Public information about a connected server. Credentials stay in SecretStore. */
export type RemoteHost = Place;

interface StoredRemoteHost extends RemoteHost {
  /** Per-thread Desktop bridge capability overrides, keyed by raw (unscoped) cloud thread ID. */
  threadBridgeCapabilities?: Record<string, string[]>;
}

/** Accept HTTPS origins, and HTTP only for loopback development. */
export function remoteOrigin(input: string): string {
  const url = new URL(input);
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('Enter an HTTPS server origin without a path or credentials.');
  }

  return url.origin;
}

/** Only offer key sharing on the transport the server allows. */
function publicHost(host: StoredRemoteHost): RemoteHost {
  const { threadBridgeCapabilities: _threadCaps, ...rest } = host;
  const capabilities = [...rest.capabilities];
  const bridgeCapabilities = rest.bridgeCapabilities ? [...rest.bridgeCapabilities] : [];
  if (rest.url.startsWith('http:') && !capabilities.includes('byokHttp')) {
    return { ...rest, capabilities: capabilities.filter((capability) => capability !== 'byok'), bridgeCapabilities };
  }

  return { ...rest, capabilities, bridgeCapabilities };
}

/** Maintains stable host IDs independently of project and thread IDs on those hosts. */
export class RemoteHosts {
  private readonly hosts: StoredRemoteHost[];

  constructor(
    private readonly file: string,
    private readonly secrets: SecretStore
  ) {
    this.hosts = readJson<StoredRemoteHost[]>(file, []);
  }

  list(): RemoteHost[] {
    return this.hosts.map(publicHost);
  }

  add(input: string, discovery: HostDiscovery, credential: string): RemoteHost {
    const url = remoteOrigin(input);
    if (this.hosts.some((host) => host.url === url)) {
      throw new Error('This server is already connected.');
    }

    const host: RemoteHost = {
      id: randomUUID(),
      url,
      name: discovery.name,
      mode: discovery.mode,
      auth: discovery.auth,
      capabilities: [...discovery.capabilities]
    };
    this.secrets.setKey(`remote:${host.id}`, credential);
    try {
      writeJson(this.file, [...this.hosts, host], { mode: 0o600 });
    } catch (error) {
      this.secrets.remove(`remote:${host.id}`);
      throw error;
    }

    this.hosts.push(host);

    return publicHost(host);
  }

  credential(id: string): string | undefined {
    return this.hosts.some((host) => host.id === id) ? this.secrets.key(`remote:${id}`) : undefined;
  }

  setCredential(id: string, credential: string, discovery?: HostDiscovery): void {
    if (!this.hosts.some((host) => host.id === id)) {
      throw new Error('Unknown cloud');
    }

    this.secrets.setKey(`remote:${id}`, credential);
    if (discovery) {
      const host = this.hosts.find((item) => item.id === id)!;
      Object.assign(host, { name: discovery.name, mode: discovery.mode, auth: discovery.auth, capabilities: [...discovery.capabilities] });
      writeJson(this.file, this.hosts, { mode: 0o600 });
    }
  }

  /** Records what the server says it can do now, since an admin can turn a capability (such as BYOK) off after pairing. True when the list changed. */
  setCapabilities(id: string, capabilities: HostCapability[]): boolean {
    const host = this.hosts.find((item) => item.id === id);
    if (!host) {
      return false;
    }

    const isSame = host.capabilities.length === capabilities.length && capabilities.every((capability) => host.capabilities.includes(capability));
    if (isSame) {
      return false;
    }

    host.capabilities = [...capabilities];
    writeJson(this.file, this.hosts, { mode: 0o600 });

    return true;
  }

  /** Saves which local Desktop capabilities the user opted to bridge to this cloud. */
  setBridgeCapabilities(id: string, capabilities: string[]): string[] {
    const host = this.hosts.find((item) => item.id === id);
    if (!host) {
      throw new Error('Unknown cloud');
    }

    const next = [...new Set(capabilities.filter((capability) => typeof capability === 'string' && capability.length > 0))].sort();
    host.bridgeCapabilities = next;
    writeJson(this.file, this.hosts, { mode: 0o600 });

    return [...next];
  }

  /** Reads all per-thread bridge capability overrides stored for this cloud (keyed by raw cloud thread ID). */
  threadBridgeCapabilities(id: string): Record<string, string[]> {
    const host = this.hosts.find((item) => item.id === id);
    if (!host?.threadBridgeCapabilities) {
      return {};
    }

    return Object.fromEntries(Object.entries(host.threadBridgeCapabilities).map(([threadId, caps]) => [threadId, [...caps]]));
  }

  /** Saves per-thread Desktop bridge capabilities for one raw cloud thread ID. */
  setThreadBridgeCapabilities(id: string, rawThreadId: string, capabilities: string[]): string[] {
    const host = this.hosts.find((item) => item.id === id);
    if (!host) {
      throw new Error('Unknown cloud');
    }

    const next = [...new Set(capabilities.filter((capability) => typeof capability === 'string' && capability.length > 0))].sort();
    const map = { ...(host.threadBridgeCapabilities ?? {}) };
    if (next.length) {
      map[rawThreadId] = next;
    } else {
      delete map[rawThreadId];
    }

    host.threadBridgeCapabilities = map;
    writeJson(this.file, this.hosts, { mode: 0o600 });

    return [...next];
  }

  remove(id: string): void {
    const index = this.hosts.findIndex((host) => host.id === id);
    if (index < 0) {
      return;
    }

    const remaining = this.hosts.filter((host) => host.id !== id);
    writeJson(this.file, remaining, { mode: 0o600 });
    this.hosts.splice(index, 1);

    this.secrets.remove(`remote:${id}`);
  }
}
