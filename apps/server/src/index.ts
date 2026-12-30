import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import type { HubConfig } from './hub/config';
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

async function doctorInput(deployment: Deployment, hubConfig: HubConfig | undefined): Promise<DoctorInput> {
  const dataDir = resolve(argValue('--data-dir') ?? process.env['PENGY_DATA_DIR'] ?? join(homedir(), '.mempengy-server'));
  const isMultiReplica = Boolean(process.env.PENGY_PEER_URL?.trim()) || process.env.PENGY_MULTI_REPLICA === 'true';
  const configuredProvisioner = hubConfig?.compute.provisioner;
  const provisioner = configuredProvisioner && configuredProvisioner !== 'none' ? configuredProvisioner : (process.env.PENGY_PROVISIONER ?? 'none');

  return {
    deployment,
    dataDir,
    databaseUrl: process.env.PENGY_DATABASE_URL,
    blobUrl: process.env.PENGY_BLOB_URL,
    isMultiUser: !!hubConfig,
    isMultiReplica,
    provisioner,
    publicUrl: argValue('--public-url') ?? process.env['PENGY_PUBLIC_URL'],
    hubPublicUrl: hubConfig?.publicUrl
  };
}

async function main() {
  if (process.argv[2] === 'outgoing-proxy') {
    const { createOutgoingProxy } = await import('./outgoing-proxy');
    createOutgoingProxy(process.env.PENGY_PROXY_HOSTS, undefined, { allowedPorts: process.env.PENGY_PROXY_ALLOWED_PORTS }).listen(3128, '0.0.0.0');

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

  // The same checks as `doctor`, before anything starts: a server that cannot work says why and does not start.
  const checks = await runChecks(await doctorInput(deployment, await loadOptionalHubConfig()));
  for (const check of checks.filter((item) => item.status !== 'ok')) {
    console.error(`[mempengy-server] ${check.status === 'fail' ? 'Cannot start' : 'Note'}: ${check.message}`);
  }

  if (checks.some((check) => check.status === 'fail')) {
    process.exit(1);
  }

  const options = { deployment, hubConfig: await loadOptionalHubConfig(), argValue };
  const { runContainerControl } = await import('./container-control');

  return runContainerControl(options);
}

main().catch((error) => {
  if (error instanceof DeploymentError) {
    console.error(`[mempengy-server] ${error.message}`);
    process.exit(1);
  }

  console.error('[mempengy-server] Fatal error:', error);
  process.exit(1);
});
