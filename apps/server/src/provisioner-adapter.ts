import { ProvisionError } from '@mempengy/hub-sdk/errors';
import { computeEnvironment, type Provisioner, type RuntimeHandle, type SpawnRequest } from '@mempengy/hub-sdk/provisioner';
import {
  DEFAULT_WORKSPACE_ROOT,
  ProvisionRefused,
  type ComputeProvisioner,
  type ProvisionFailureCode,
  type ProvisionStart
} from '@mempengy/core/provisioning/types';
import type { LocationConfig, LocationService } from '@mempengy/core/provisioning/locations';

const FAILURE_MAP: Record<ProvisionError['kind'], ProvisionFailureCode> = {
  capacity: 'offline',
  quota: 'over_quota',
  image: 'not_configured',
  timeout: 'timeout',
  invalidIdentity: 'invalid_identity'
};

/** Adapts an admin-pluggable `@mempengy/hub-sdk` `Provisioner` module to core's `ComputeProvisioner` contract. */
export function adaptModuleProvisioner(id: string, module: Provisioner, options: { profiles?: { id: string; label: string }[] } = {}): ComputeProvisioner {
  const handles = new Map<string, RuntimeHandle>();

  return {
    id,
    profiles: () => (options.profiles ?? []).map(({ id: profileId, label }) => ({ id: profileId, label })),
    async start(request: ProvisionStart): Promise<void> {
      const runtimeId = request.containerId ?? request.workspaceId;
      const spawnRequest: SpawnRequest = {
        runtimeId,
        user: {
          id: request.ownerId,
          ...(request.username ? { name: request.username } : {}),
          groups: request.identity?.groups ?? [],
          attributes: request.identity?.attributes ?? {}
        },
        projectId: request.workspaceId,
        workspace: { path: request.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT },
        locations: (request.locations ?? []).map((location) => ({ ...location, delivery: 'mount' })),
        env: {
          ...computeEnvironment({
            hubUrl: request.hubUrl,
            joinToken: request.joinToken,
            workspaceRoot: request.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT,
            outgoingProxy: process.env['PENGY_OUTGOING_PROXY'],
            username: request.username
          }),
          ...(request.profile ? { PENGY_PROFILE: request.profile } : {})
        }
      };

      try {
        const handle = await module.spawn(spawnRequest);
        handles.set(runtimeId, handle);
      } catch (error) {
        if (error instanceof ProvisionError) {
          throw new ProvisionRefused(FAILURE_MAP[error.kind] ?? 'failed', error.message);
        }

        throw error;
      }
    },
    async release(containerId: string): Promise<void> {
      let handle = handles.get(containerId);
      handles.delete(containerId);
      if (!handle) {
        const listed = await module.list();
        handle = listed.find((entry) => entry.runtimeId === containerId);
      }

      if (handle) {
        await module.stop(handle);
      }
    },
    stopAll(): void {
      const active = [...handles.values()];
      handles.clear();
      for (const handle of active) {
        void module.stop(handle).catch((error: unknown) => {
          console.warn(`[provisioning] Could not stop module runtime ${handle.runtimeId}: ${(error as Error).message}`);
        });
      }
    },
    serves(location: LocationConfig): LocationService {
      const result = module.serves({ id: location.id, name: location.name, path: location.path, access: location.access });
      if (result instanceof Promise) {
        // Async `serves` is validated asynchronously at startup; synchronous fallback reports mountable until checked.
        return { mount: true, stage: false, scoped: false, enforcesReadOnly: false };
      }

      return result;
    }
  };
}
