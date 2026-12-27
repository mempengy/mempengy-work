import type { HostDiscovery } from './transport';
import type { ThreadRow, WorkspaceTree } from './ipc';

/** Host information safe to send to a window. */
export interface Place {
  id: string;
  url: string;
  name: string;
  mode: HostDiscovery['mode'];
  auth: HostDiscovery['auth'];
  capabilities: string[];
}

export type PlaceLibrary = { placeId: string; tree: WorkspaceTree; threads: ThreadRow[] } | { placeId: string; error: string };
