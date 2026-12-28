/** A kind of computer an administrator offers, by name. Sizes are optional: none means what the platform gives by default. */
export interface ComputeProfile {
  id: string;
  label: string;
  /** Memory limit in megabytes. */
  memoryMb?: number;
  /** CPU limit, in cores (0.5 is half a core). */
  cpus?: number;
}

/** What names a started computer and what the person never sees: a short digest of who it is for, never the owner's id itself. */
export function resourceNameOf(prefix: string, digest: string, suffix: string): string {
  return `${prefix}-${digest.slice(0, 12)}-${suffix}`;
}

/** The environment every started computer gets. The token is for one start, and the server's own secrets are never passed. */
export function computeEnvironment(request: {
  hubUrl: string;
  joinToken: string;
  workspaceRoot?: string;
  idleExitMinutes?: number;
  home?: string;
}): Record<string, string> {
  return {
    PENGY_ROLES: 'compute',
    // The computer is a container or a pod: where bubblewrap cannot start, that is the boundary.
    PENGY_ISOLATION: 'container',
    PENGY_HUB_URL: request.hubUrl,
    PENGY_JOIN_TOKEN: request.joinToken,
    PENGY_WORKSPACE_ROOT: request.workspaceRoot || '/workspace',
    ...(request.home ? { HOME: request.home } : {}),
    ...(request.idleExitMinutes ? { PENGY_IDLE_EXIT_MINUTES: String(request.idleExitMinutes) } : {})
  };
}
