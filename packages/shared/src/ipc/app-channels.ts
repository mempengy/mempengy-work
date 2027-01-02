import type { ScreenPoint } from '../pane-drag';
import type { AppEnvironment, CliStatus, OpenRequest } from './common';
import type { DataProgress, DataUsage, ImportPreview } from './data';
import type { PublicSettings } from './settings';
import type { Place, PlaceLibrary } from '../places';
import type { ContribChannel } from '../contrib';
import type { Channel } from './index';

/** A local loopback tunnel forwarding a port from a running job on a remote cloud. */
export interface TunnelInfo {
  placeId: string;
  /** Scoped chat identifier (`pengy-place:<placeId>:<threadId>`). */
  threadId: string;
  remotePort: number;
  localPort: number;
  url: string;
}

/** The app itself: windows, the command line tool and the data it keeps. */
export interface AppIpc {
  'places:localProviders': () => { id: string; label: string }[];
  'places:shareKey': (id: string, providerId?: string) => PublicSettings;
  'places:connect': (id?: string, url?: string) => void;
  'places:list': () => Promise<Place[]>;
  'places:libraries': () => PlaceLibrary[];
  /** One cloud's library, so a change there does not read every other cloud's. */
  'places:library': (id: string) => PlaceLibrary;
  /** Forwards a core or feature call to a cloud. Callers go through `invokeAtPlace` or `invokeFeature`, which type the arguments and result. */
  'places:invoke': (id: string, channel: Channel | ContribChannel, args: unknown[]) => unknown;
  'places:remove': (id: string) => void;
  /** Reads which local Desktop capabilities the user opted to bridge to a cloud. */
  'places:getBridgeCapabilities': (id: string) => string[];
  /** Updates which local Desktop capabilities the user opts to bridge to a cloud. */
  'places:setBridgeCapabilities': (id: string, capabilities: string[]) => string[];
  /** Reads per-chat Desktop bridge capabilities enabled for a scoped cloud chat. */
  'places:getThreadBridgeCapabilities': (scopedThreadId: string) => string[];
  /** Updates per-chat Desktop bridge capabilities for a scoped cloud chat. */
  'places:setThreadBridgeCapabilities': (scopedThreadId: string, capabilities: string[]) => string[];
  /** Opens (or returns an existing) loopback tunnel to a running job's port on a cloud, optionally opening it in the system browser. */
  'tunnels:open': (threadId: string, remotePort: number, shouldOpenBrowser?: boolean) => TunnelInfo;
  /** Closes an active loopback tunnel for a cloud job's port. */
  'tunnels:close': (threadId: string, remotePort: number) => void;
  /** Active loopback tunnels on this Desktop instance. */
  'tunnels:list': () => TunnelInfo[];
  /** Execution surface (`electron` vs `web`), platform, and supported host capabilities. */
  'app:environment': () => AppEnvironment;
  /** The folder waiting to be opened, once; null when there is none. */
  'app:takeOpenRequest': () => OpenRequest | null;
  /** The Electron window ID of the caller window. */
  'windows:id': () => number;
  /** Closes the calling window. */
  'windows:close': () => void;
  /** Broadcasts whether a conversation drag is currently active across all app windows. */
  'windows:setDragActive': (isActive: boolean, title?: string) => void;
  /** Notifies a source window that one of its panes was docked into another window. */
  'windows:paneMovedOut': (sourceWindowId: number, sourcePaneId: string) => void;
  /** Spawns a new full-shell window (sidebar collapsed) if the cursor was released outside all app windows. */
  'windows:tearOut': (payload: {
    threadId: string | null;
    sourcePaneId: string | null;
    isCopy: boolean;
    paneState?: unknown;
    dropPoint?: ScreenPoint;
  }) => boolean;
  'cli:status': () => CliStatus;
  'cli:install': () => CliStatus;
  'cli:uninstall': () => CliStatus;
  /** Bytes of chat history and of workspace files on this Mac, and how many chats there are. */
  'data:usage': () => DataUsage;
  /** Deletes every chat, project and workspace file, then restarts the app. Settings, keys, features' settings and linked folders stay. */
  'data:clear': () => void;
  /** Deletes everything the app keeps, then restarts it as a first launch. */
  'data:reset': () => void;
  /** Asks where to save, then writes every chat, document and workspace file to one zip. Resolves when finished; null if the person chose no place. */
  'data:export': () => DataProgress | null;
  /** The export or import now running, or the last one that ended. */
  'data:status': () => DataProgress | null;
  /** Stops a running export or import. Nothing half-written is kept. */
  'data:cancel': () => void;
  /** Asks for an export file and says what importing it would do. Changes nothing. */
  'data:importPick': () => ImportPreview | null;
  /** Imports the file chosen with `data:importPick`, then restarts the app. */
  'data:import': () => DataProgress;
}
