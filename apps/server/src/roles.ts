export const ROLES = ['control', 'compute'] as const;
export type Role = (typeof ROLES)[number];
export const PRESETS = ['docker', 'kubernetes'] as const;
export type Preset = (typeof PRESETS)[number];

export interface Deployment {
  preset: Preset;
  roles: ReadonlySet<Role>;
}

export class DeploymentError extends Error {
  override readonly name = 'DeploymentError';
}

export function resolveDeployment({ roles, preset }: { roles?: string; preset?: string }): Deployment {
  const selected = preset?.trim() || 'docker';
  if (selected !== 'docker' && selected !== 'kubernetes') {
    throw new DeploymentError('Use --preset docker or --preset kubernetes to isolate each workspace.');
  }

  const role = roles?.trim().toLowerCase() || 'control';
  if (role !== 'control' && role !== 'compute') {
    throw new DeploymentError('Use --roles control for the server or --roles compute for a provisioned container.');
  }

  return { preset: selected, roles: new Set([role]) };
}
