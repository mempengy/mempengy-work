import { ProvisionError } from '../errors.js';
import type { Provisioner, SpawnRequest } from '../provisioner.js';

/** A request with sensible defaults. `runtimeId` is unique per call unless given. */
export function createSpawnRequest(overrides: Partial<SpawnRequest> = {}): SpawnRequest {
  return {
    runtimeId: `conformance-${Math.random().toString(36).slice(2, 10)}`,
    user: { id: 'test:user', groups: [], attributes: {} },
    projectId: 'project-1',
    workspace: { path: '/workspace' },
    locations: [],
    env: { PENGY_RUN_TOKEN: 'opaque-run-token' },
    ...overrides
  };
}

export interface ProvisionerFixtures {
  /** Builds the request for one run. Defaults to `createSpawnRequest`. */
  request?: () => SpawnRequest;
  /** Returns a new instance over the same backing resources, as after a Control Plane restart. Enables the adopt check. */
  restart?: () => Promise<Provisioner>;
  /** A request the module must refuse with a typed `ProvisionError` of this kind, for example an identity with a bad uid. */
  refused?: { request: SpawnRequest; kind: ProvisionError['kind'] };
}

async function checkLifecycle(provisioner: Provisioner, request: SpawnRequest, fixtures: ProvisionerFixtures, problems: string[]): Promise<void> {
  const handle = await provisioner.spawn(request);
  try {
    if (handle.runtimeId !== request.runtimeId) {
      problems.push('spawn: the handle must carry the requested `runtimeId`');
    }

    if (typeof handle.providerId !== 'string' || !handle.providerId) {
      problems.push('spawn: the handle needs a `providerId`');
    }

    const again = await provisioner.spawn(request);
    if (again.providerId !== handle.providerId) {
      problems.push('spawn is not idempotent: a second spawn with the same `runtimeId` made another runtime');
    }

    const status = await provisioner.status(handle);
    if (status !== 'starting' && status !== 'running') {
      problems.push(`status after spawn was "${status}", expected "starting" or "running"`);
    }

    const listed = await provisioner.list();
    const matching = listed.filter((item) => item.runtimeId === request.runtimeId);
    if (matching.length !== 1) {
      problems.push(`list returned ${matching.length} entries for the runtime, expected exactly 1`);
    }

    if (fixtures.restart) {
      const restarted = await fixtures.restart();
      const adopted = await restarted.list();
      if (!adopted.some((item) => item.runtimeId === request.runtimeId)) {
        problems.push('a restarted module cannot list a live runtime, so the server could not adopt it');
      }
    }
  } finally {
    await provisioner.stop(handle);
  }

  await provisioner.stop(handle);
  const stopped = await provisioner.status(handle).catch(() => 'stopped' as const);
  if (stopped !== 'stopped' && stopped !== 'failed') {
    problems.push(`status after stop was "${stopped}", expected "stopped"`);
  }
}

async function checkRefusal(provisioner: Provisioner, refused: NonNullable<ProvisionerFixtures['refused']>, problems: string[]): Promise<void> {
  try {
    const handle = await provisioner.spawn(refused.request);
    await provisioner.stop(handle).catch(() => {});
    problems.push('refused: spawn succeeded but must fail');
  } catch (error) {
    if (!(error instanceof ProvisionError)) {
      problems.push('refused: failed with a plain error, not a ProvisionError');
    } else if (error.kind !== refused.kind) {
      problems.push(`refused: failed as "${error.kind}", expected "${refused.kind}"`);
    }
  }
}

/**
 * Runs the contract checks every provisioner must pass: spawn is idempotent on `runtimeId`, `list` returns what was created,
 * `stop` is idempotent, a restarted instance adopts live runtimes, and refusals are typed. Returns problems; empty means conformant.
 * Creates and stops real runtimes, so point it at a test backend.
 */
export async function checkProvisionerConformance(provisioner: Provisioner, fixtures: ProvisionerFixtures = {}): Promise<string[]> {
  if (provisioner?.apiVersion !== 1) {
    return ['`apiVersion` must be 1'];
  }

  const problems: string[] = [];
  const request = (fixtures.request ?? (() => createSpawnRequest()))();
  try {
    await checkLifecycle(provisioner, request, fixtures, problems);
  } catch (error) {
    problems.push(`lifecycle failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (fixtures.refused) {
    await checkRefusal(provisioner, fixtures.refused, problems);
  }

  return problems;
}
