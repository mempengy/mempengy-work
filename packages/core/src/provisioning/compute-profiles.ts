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

/**
 * The one command of the image that runs a user's agent. The shell takes the token out of the environment and hands it over on standard
 * input; `exec` replaces the shell, so no process is left with the token in its environment.
 */
export const AGENT_COMMAND = [
  '/bin/sh',
  '-c',
  'token="$PENGY_JOIN_TOKEN"; unset PENGY_JOIN_TOKEN; exec node apps/server/dist/index.js container <<END\n$token\nEND'
];

/** What a user's container may use when no profile says, and how little is set aside for it while idle. */
export const AGENT_LIMITS = { memoryMb: 4096, cpus: 2, processes: 4096, idleMemoryMb: 256, idleCpus: 0.1 };

/** The environment every started container gets. The token is for one start, and the server's own secrets are never passed. */
export function computeEnvironment(request: {
  role?: 'agent';
  /** The operator's proxy for connections out of a user's container. */
  outgoingProxy?: string;
  hubUrl: string;
  joinToken: string;
  workspaceRoot?: string;
  idleExitMinutes?: number;
  home?: string;
  /** Identifies which user the container belongs to (for operators inspecting pods). */
  username?: string;
}): Record<string, string> {
  return {
    PENGY_CONTAINER_HUB_URL: request.hubUrl,
    PENGY_JOIN_TOKEN: request.joinToken,
    PENGY_WORKSPACE_ROOT: request.workspaceRoot || '/workspace',
    ...(request.home ? { HOME: request.home } : {}),
    ...(request.outgoingProxy ? { PENGY_OUTGOING_PROXY: request.outgoingProxy } : {}),
    ...(request.username ? { PENGY_USERNAME: request.username } : {})
  };
}
