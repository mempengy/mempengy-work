import type { ModuleContext } from './context.js';

export type LocationAccess = 'read-only' | 'read-write';

/** What a module is told about a location when it is asked whether it can serve it. */
export interface LocationDescriptor {
  id: string;
  name: string;
  path: string;
  access: LocationAccess;
}

/** A module's answer for one location. Nothing here names a filesystem type. */
export interface LocationService {
  /** Can attach it live, in place. */
  mount: boolean;
  /** Can copy it in and out of scratch space. */
  stage: boolean;
  /** The workspace cannot reach beyond the user's own directory, even as root inside it. */
  scoped: boolean;
  /** Read-only is enforced below the workspace, not just by convention. */
  enforcesReadOnly: boolean;
  /** Plain words for the administrator when nothing works. */
  reason?: string;
}

export interface StagingLimits {
  /** Scratch space available for copies. */
  maxBytes?: number;
  /** Short-lived runtimes limit what staging can do. */
  maxRuntimeSeconds?: number;
}

export interface ProvisionerUser {
  id: string;
  name?: string;
  email?: string;
  groups: string[];
  /** Named, validated values from the authenticator, such as `username`, `uid` or `gid`. Never raw claims. */
  attributes: Record<string, string | number>;
}

export interface SpawnLocation extends LocationDescriptor {
  delivery: 'mount' | 'stage';
}

export interface SpawnRequest {
  /** Assigned by the server. `spawn` is idempotent on it. */
  runtimeId: string;
  user: ProvisionerUser;
  projectId: string;
  workspace: { path: string };
  locations: SpawnLocation[];
  /** Includes an opaque run token. The module never sees claims, organization keys, BYOK keys or connector tokens. */
  env: Record<string, string>;
}

export interface RuntimeHandle {
  runtimeId: string;
  /** The module's own identifier for what it created, for example a pod name. */
  providerId: string;
}

export type RuntimeStatus = 'starting' | 'running' | 'stopped' | 'failed';

export interface Provisioner {
  readonly apiVersion: 1;
  /** Whether and how this module can deliver a location. Asked at startup; the server fails fast on a location nothing serves. */
  serves(location: LocationDescriptor): LocationService | Promise<LocationService>;
  staging?(): StagingLimits;
  /** Idempotent on `request.runtimeId`. Failures are `ProvisionError`. The runtime dials out, so no address is returned. */
  spawn(request: SpawnRequest): Promise<RuntimeHandle>;
  status(handle: RuntimeHandle): Promise<RuntimeStatus>;
  /** Idempotent. */
  stop(handle: RuntimeHandle): Promise<void>;
  /** Everything this module created, tagged with the server-assigned `runtimeId`, for reconciliation after a restart. */
  list(): Promise<RuntimeHandle[]>;
}

export type ProvisionerFactory = (options: unknown, context: ModuleContext) => Provisioner | Promise<Provisioner>;

export * from './provisioner-runtime.js';
