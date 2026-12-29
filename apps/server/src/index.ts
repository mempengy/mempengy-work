import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import type { HubConfig } from './hub/config';
import { proxyAgentFor, startComputeRole } from '@mempengy/core/workspace/remote';
import { reportOf, runChecks, type DoctorInput } from './doctor';
import { DeploymentError, resolveDeployment, type Deployment } from './roles';

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);

  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function loadOptionalHubConfig() {
  const file = argValue('--hub-config') ?? process.env['PENGY_HUB_CONFIG'];

  if (!file) {
    return undefined;
  }

  const { loadHubConfig } = await import('./hub/config');

  return loadHubConfig(file);
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function deploymentOfProcess(): Deployment {
  return resolveDeployment({
    roles: argValue('--roles') ?? process.env['PENGY_ROLES'],
    preset: argValue('--preset') ?? process.env['PENGY_PRESET'],
    hasAcknowledgedSharedTrust: hasFlag('--acknowledge-shared-trust') || process.env['PENGY_ACKNOWLEDGE_SHARED_TRUST'] === 'true'
  });
}

/** Where the compute role keeps its key and its snapshots. */
const computeDataDir = () => resolve(argValue('--data-dir') ?? process.env['PENGY_DATA_DIR'] ?? join(homedir(), '.mempengy-compute'));

/** `--join <url>`, or `--hub <url>` / PENGY_HUB_URL: the server a compute process serves. */
const hubUrlOfProcess = () => argValue('--join') ?? argValue('--hub') ?? process.env['PENGY_HUB_URL'];

async function runCompute() {
  const hubUrl = hubUrlOfProcess();
  if (!hubUrl) {
    throw new DeploymentError('A compute process needs the server to join: --join <url>.');
  }

  const compute = await startComputeRole({
    hubUrl,
    dataDir: computeDataDir(),
    credential: process.env['PENGY_COMPUTE_CREDENTIAL'],
    idleExitMs: Number(process.env['PENGY_IDLE_EXIT_MINUTES'] ?? 0) * 60_000 || undefined,
    unsavedGraceMs:
      Number.isFinite(Number(process.env['PENGY_UNSAVED_GRACE_MINUTES'])) && process.env['PENGY_UNSAVED_GRACE_MINUTES']
        ? Number(process.env['PENGY_UNSAVED_GRACE_MINUTES']) * 60_000
        : undefined,
    joinToken: argValue('--token') ?? process.env['PENGY_JOIN_TOKEN'],
    agent: await proxyAgentFor(hubUrl),
    onStatus: (status) => console.log(`[mempengy-compute] ${status}`),
    onRefused: (reason) => {
      console.error(`[mempengy-compute] The server turned this computer away: ${reason}`);
      process.exitCode = 1;
    }
  });
  const stop = () => {
    compute.stop();
    process.exit();
  };

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

async function doctorInput(deployment: Deployment, hubConfig: HubConfig | undefined): Promise<DoctorInput> {
  const isCompute = deployment.roles.has('compute');
  const dataDir = isCompute ? computeDataDir() : resolve(argValue('--data-dir') ?? process.env['PENGY_DATA_DIR'] ?? join(homedir(), '.mempengy-server'));

  return {
    deployment,
    dataDir,
    databaseUrl: process.env.PENGY_DATABASE_URL,
    blobUrl: process.env.PENGY_BLOB_URL,
    isMultiUser: !!hubConfig,
    publicUrl: argValue('--public-url') ?? process.env['PENGY_PUBLIC_URL'],
    hubPublicUrl: hubConfig?.publicUrl,
    hubUrl: hubUrlOfProcess(),
    hasJoinMaterial: !!(
      process.env['PENGY_COMPUTE_CREDENTIAL'] ||
      argValue('--token') ||
      process.env['PENGY_JOIN_TOKEN'] ||
      existsSync(join(dataDir, 'credential'))
    )
  };
}

async function main() {
  if (process.argv[2] === 'outgoing-proxy') {
    const { createOutgoingProxy } = await import('./outgoing-proxy');
    createOutgoingProxy(process.env.PENGY_PROXY_HOSTS).listen(3128, '0.0.0.0');

    return;
  }

  // A user's container is not a deployment of the server: nothing below applies to it.
  if (process.argv[2] === 'container') {
    const { runContainerRole } = await import('./container-role');

    return runContainerRole();
  }

  const deployment = deploymentOfProcess();
  if (process.argv[2] === 'doctor') {
    const checks = await runChecks(await doctorInput(deployment, await loadOptionalHubConfig()));
    console.log(reportOf(checks));
    process.exitCode = checks.some((check) => check.status === 'fail') ? 1 : 0;

    return;
  }

  if (deployment.roles.has('compute')) {
    // A computer that cannot join says so in one line; it is not a crash.
    return runCompute().catch((error: Error) => {
      console.error(`[mempengy-compute] ${error.message}`);
      process.exit(1);
    });
  }

  // The same checks as `doctor`, before anything starts: a server that cannot work says why and does not start.
  const checks = await runChecks(await doctorInput(deployment, await loadOptionalHubConfig()));
  for (const check of checks.filter((item) => item.status !== 'ok')) {
    console.error(`[mempengy-server] ${check.status === 'fail' ? 'Cannot start' : 'Note'}: ${check.message}`);
  }

  if (checks.some((check) => check.status === 'fail')) {
    process.exit(1);
  }

  // Everything the control role needs is loaded here and not before, so a compute process carries none of it.
  const options = { deployment, hubConfig: await loadOptionalHubConfig(), argValue };
  if (process.env.PENGY_AGENT_IN_CONTAINER === '1') {
    const { runContainerControl } = await import('./container-control');

    return runContainerControl(options);
  }

  const { runControl } = await import('./control');
  await runControl(options);
}

main().catch((error) => {
  if (error instanceof DeploymentError) {
    console.error(`[mempengy-server] ${error.message}`);
    process.exit(2);
  }

  console.error('[mempengy-server] Fatal error:', error);
  process.exit(1);
});
