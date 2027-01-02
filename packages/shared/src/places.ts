import type { HostDiscovery } from './transport';
import type { ThreadRow, WorkspaceTree } from './ipc';
import type { AccountIdentity } from './account-identity';

/**
 * What a host can do, as it advertises itself. The core's own; a feature adds the ones it needs to `FeatureHostCapabilities`.
 * `repositoryProjects`: a code project is a repository's address, because the host has no folders to choose from.
 */
export const HOST_CAPABILITIES = [
  'byok',
  'byokHttp',
  'livestreamBrowser',
  'nativeBrowser',
  'localFolders',
  'windowTearOut',
  'repositoryProjects',
  'portTunnel',
  'clientBridge'
] as const;

/** Name a capability a feature declares in `hostCapabilities` here too, so the compiler knows it (see `FeatureArtifactKinds`). */
export interface FeatureHostCapabilities {}

export type HostCapability = (typeof HOST_CAPABILITIES)[number] | keyof FeatureHostCapabilities;

/** Host information safe to send to a window. */
export interface Place {
  id: string;
  url: string;
  name: string;
  displayName?: string;
  account?: AccountIdentity;
  mode: HostDiscovery['mode'];
  auth: HostDiscovery['auth'];
  capabilities: HostCapability[];
  /** Local Desktop capabilities the user opted to bridge to this cloud (stored locally on Desktop). */
  bridgeCapabilities?: string[];
}

export type PlaceLibrary = { placeId: string; tree: WorkspaceTree; threads: ThreadRow[] } | { placeId: string; error: string };
