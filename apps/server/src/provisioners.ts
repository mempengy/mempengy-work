import { join } from 'node:path';
import { DockerProvisioner } from '@mempengy/core/provisioning/docker-provisioner';
import { inClusterOptions, KubernetesProvisioner } from '@mempengy/core/provisioning/kubernetes-provisioner';
import { ProcessProvisioner } from '@mempengy/core/provisioning/process-provisioner';
import type { ComputeProvisioner } from '@mempengy/core/provisioning/types';
import type { ComputeStartConfig } from './hub/config';

export type ProvisionerKind = 'process' | 'docker' | 'kubernetes';

/** What the administrator set, as the Hub config's `compute` section gives it or the environment fills it in. */
export function provisionerSettings(
  settings: Partial<ComputeStartConfig> | undefined,
  environment: NodeJS.ProcessEnv = process.env
): Partial<ComputeStartConfig> {
  return {
    ...settings,
    image: settings?.image ?? environment['PENGY_COMPUTE_IMAGE'],
    hubUrl: settings?.hubUrl ?? environment['PENGY_COMPUTE_HUB_URL'],
    network: settings?.network ?? environment['PENGY_COMPUTE_NETWORK'],
    networkRange: settings?.networkRange ?? environment['PENGY_COMPUTE_NETWORK_RANGE'],
    namespace: settings?.namespace ?? environment['PENGY_COMPUTE_NAMESPACE'],
    workspaceRoot: settings?.workspaceRoot ?? environment['PENGY_COMPUTE_WORKSPACE_ROOT']
  };
}

/** The provisioner for `kind`, and the address a computer it starts reaches this server at. */
export function createProvisioner(
  kind: ProvisionerKind,
  settings: Partial<ComputeStartConfig>,
  local: { dataDir: string; port: number }
): { provisioner: ComputeProvisioner; hubUrl: string; where: string } {
  if (kind === 'process') {
    return {
      provisioner: new ProcessProvisioner({ command: [process.execPath, ...process.execArgv, process.argv[1]], dataRoot: join(local.dataDir, 'provisioned') }),
      hubUrl: `http://127.0.0.1:${local.port}`,
      where: 'as a process of this server'
    };
  }

  if (!settings.image) {
    throw new Error(`The ${kind} provisioner needs the compute image (compute.image, or PENGY_COMPUTE_IMAGE).`);
  }

  if (!settings.hubUrl) {
    throw new Error(`The ${kind} provisioner needs the address a started computer reaches this server at (compute.hubUrl, or PENGY_COMPUTE_HUB_URL).`);
  }

  if (kind === 'docker') {
    return {
      provisioner: new DockerProvisioner({
        image: settings.image,
        network: settings.network,
        networkRange: settings.networkRange,
        socketPath: settings.socketPath,
        baseUrl: settings.dockerUrl,
        profiles: settings.profiles,
        backing: settings.backing,
        homeLocation: settings.homeLocation,
        minUid: settings.minUid,
        outgoingProxy: process.env['PENGY_OUTGOING_PROXY']
      }),
      hubUrl: settings.hubUrl,
      where: `as a Docker container of ${settings.image}`
    };
  }

  return {
    provisioner: new KubernetesProvisioner(
      inClusterOptions({
        image: settings.image,
        imagePullPolicy: settings.imagePullPolicy,
        namespace: settings.namespace,
        podNamePrefix: settings.podNamePrefix,
        profiles: settings.profiles,
        nodeSelector: settings.nodeSelector,
        runtimeClassName: settings.runtimeClassName,
        imagePullSecrets: settings.imagePullSecrets,
        backing: settings.backing,
        homeLocation: settings.homeLocation,
        minUid: settings.minUid,
        outgoingProxy: process.env['PENGY_OUTGOING_PROXY']
      })
    ),
    hubUrl: settings.hubUrl,
    where: `as a pod of ${settings.image}`
  };
}
