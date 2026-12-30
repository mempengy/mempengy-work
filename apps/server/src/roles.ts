// Which deployment preset the server runs under. Presets are set by `--preset` or `PENGY_PRESET`.

export const ROLES = ['control', 'loop'] as const;
export type Role = (typeof ROLES)[number];

export const PRESETS = ['docker', 'kubernetes'] as const;
export type Preset = (typeof PRESETS)[number];

export interface Deployment {
  preset: Preset;
  /** What this process runs. The control plane serves windows and starts each user's agent container. */
  roles: ReadonlySet<Role>;
  /** Whether users' containers run as local child processes (process provisioner). */
  hasLocalCompute: boolean;
  /** The person who runs the server has said that every user may be trusted with this machine. */
  hasAcknowledgedSharedTrust: boolean;
}

export class DeploymentError extends Error {
  override readonly name = 'DeploymentError';
}

interface Inputs {
  roles?: string;
  preset?: string;
  hasAcknowledgedSharedTrust?: boolean;
}

export function resolveDeployment({ roles, preset, hasAcknowledgedSharedTrust = false }: Inputs): Deployment {
  const chosenPreset = (preset?.trim() || 'docker') as Preset;
  if (!PRESETS.includes(chosenPreset)) {
    throw new DeploymentError(`"${preset}" is not a preset. The presets are ${PRESETS.join(', ')}.`);
  }

  const names = (roles?.trim() || 'control,loop')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  const set = new Set<Role>();
  for (const name of names) {
    if (name === 'all') {
      set.add('control');
      set.add('loop');
    } else if ((ROLES as readonly string[]).includes(name)) {
      set.add(name as Role);
    } else {
      throw new DeploymentError(`"${name}" is not a role. The roles are ${ROLES.join(', ')}, or all.`);
    }
  }

  if (set.has('loop') && !set.has('control')) {
    throw new DeploymentError('The loop role cannot run apart from the control role. Use --roles control.');
  }

  if (set.has('control')) {
    set.add('loop');
  }

  if (names.length > 0 && set.size === 0) {
    throw new DeploymentError('No role was given.');
  }

  return { preset: chosenPreset, roles: set, hasLocalCompute: false, hasAcknowledgedSharedTrust };
}

/**
 * The rule for a server that runs users' commands on its own machine (process provisioner): they run inside this process's trust
 * domain, so with several users it must be said that this is meant. Returns a sentence, or null when nothing is wrong.
 */
export function sharedTrustProblem(deployment: Deployment, isMultiUser: boolean): string | null {
  if (!isMultiUser || !deployment.hasLocalCompute || deployment.hasAcknowledgedSharedTrust || !deployment.roles.has('control')) {
    return null;
  }

  return (
    "This server has several users and runs their commands on this machine, where a command can read the server's keys, its database and other users' folders. " +
    'If every user may be trusted with that, start it with --acknowledge-shared-trust (or PENGY_ACKNOWLEDGE_SHARED_TRUST=true). ' +
    "Otherwise run it with PENGY_PROVISIONER=docker or kubernetes, so each user's agent runs in its own container."
  );
}
