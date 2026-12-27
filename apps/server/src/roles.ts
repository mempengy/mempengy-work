// Which parts of the server one process runs, and what a preset fills in. Roles are set by `--roles` or `PENGY_ROLES`, a preset by
// `--preset` or `PENGY_PRESET`; a preset only supplies defaults, and any value given overrides it.

export const ROLES = ['control', 'loop', 'compute'] as const;
export type Role = (typeof ROLES)[number];

export const PRESETS = ['solo', 'team', 'docker', 'kubernetes'] as const;
export type Preset = (typeof PRESETS)[number];

export interface Deployment {
  preset: Preset;
  /** What this process runs. The loop is part of the control process in this release, so `control` always brings `loop`. */
  roles: ReadonlySet<Role>;
  /** Whether users' commands may run on this machine (as child processes of this process). */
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

/** What each preset starts from. `docker` and `kubernetes` keep users' commands off the server: their computers join it. */
const PRESET_DEFAULTS: Record<Preset, { roles: string; hasLocalCompute: boolean }> = {
  solo: { roles: 'all', hasLocalCompute: true },
  team: { roles: 'all', hasLocalCompute: true },
  docker: { roles: 'control,loop', hasLocalCompute: false },
  kubernetes: { roles: 'control,loop', hasLocalCompute: false }
};

export function resolveDeployment({ roles, preset, hasAcknowledgedSharedTrust = false }: Inputs): Deployment {
  const chosenPreset = (preset?.trim() || 'solo') as Preset;
  if (!PRESETS.includes(chosenPreset)) {
    throw new DeploymentError(`"${preset}" is not a preset. The presets are ${PRESETS.join(', ')}.`);
  }

  const defaults = PRESET_DEFAULTS[chosenPreset];
  const names = (roles?.trim() || defaults.roles)
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  const set = new Set<Role>();
  let hasLocalCompute = defaults.hasLocalCompute;
  for (const name of names) {
    if (name === 'all') {
      set.add('control');
      set.add('loop');
      hasLocalCompute = true;
    } else if ((ROLES as readonly string[]).includes(name)) {
      set.add(name as Role);
    } else {
      throw new DeploymentError(`"${name}" is not a role. The roles are ${ROLES.join(', ')}, or all.`);
    }
  }

  if (set.has('compute') && (set.has('control') || set.has('loop'))) {
    throw new DeploymentError('A process that runs the compute role runs nothing else. Use --roles compute alone, and --roles all or control for the server.');
  }

  if (set.has('loop') && !set.has('control')) {
    throw new DeploymentError('The loop role cannot run apart from the control role yet. Use --roles control (it includes the loop) or --roles all.');
  }

  if (set.has('control')) {
    set.add('loop');
  } else {
    hasLocalCompute = false;
  }

  if (names.length > 0 && set.size === 0) {
    throw new DeploymentError('No role was given.');
  }

  return { preset: chosenPreset, roles: set, hasLocalCompute, hasAcknowledgedSharedTrust };
}

/**
 * The rule for a server that runs users' commands on its own machine: they run inside this process's trust domain, so with several
 * users it must be said that this is meant. Returns a sentence, or null when nothing is wrong.
 */
export function sharedTrustProblem(deployment: Deployment, isMultiUser: boolean): string | null {
  if (!isMultiUser || !deployment.hasLocalCompute || deployment.hasAcknowledgedSharedTrust || !deployment.roles.has('control')) {
    return null;
  }

  return (
    "This server has several users and runs their commands on this machine, where a command can read the server's keys, its database and other users' folders. " +
    'If every user may be trusted with that, start it with --acknowledge-shared-trust (or PENGY_ACKNOWLEDGE_SHARED_TRUST=true). ' +
    "Otherwise run it with --preset docker or kubernetes, so each user's commands run on a computer that joins the server."
  );
}
