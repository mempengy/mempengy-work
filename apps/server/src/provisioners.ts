import { join } from 'node:path';
import { createModuleContext, createRedactingLogger, type ModuleLogger } from '@mempengy/hub-sdk/context';
import { ModuleLoadError } from '@mempengy/hub-sdk/errors';
import type { Provisioner } from '@mempengy/hub-sdk/provisioner';
import { DockerProvisioner } from '@mempengy/provisioner-docker';
import { inClusterOptions, KubernetesProvisioner } from '@mempengy/provisioner-kubernetes';
import { ProcessProvisioner } from '@mempengy/provisioner-process';
import type { ComputeProvisioner } from '@mempengy/core/provisioning/types';
import { resolveEnvironmentReferences, type ComputeStartConfig, type HubConfig } from './hub/config';
import { bundledModules } from './modules/bundled';
import { loadModule, type BundledModules } from './modules/loader';
import { adaptModuleProvisioner } from './provisioner-adapter';

export type BuiltinProvisionerKind = 'process' | 'docker' | 'kubernetes';
export type ProvisionerKind = BuiltinProvisionerKind | 'module';

export interface ProvisionerResult {
  provisioner: ComputeProvisioner;
  hubUrl: string;
  where: string;
}

type BuiltinFactory = (settings: Partial<ComputeStartConfig>, local: { dataDir: string; port: number }) => ProvisionerResult;

const defaultLogger = createRedactingLogger((level, message, fields) => {
  console[level === 'debug' ? 'log' : level](`[provisioning] ${message}`, ...(fields ? [fields] : []));
});

function requireImageAndHubUrl(kind: string, settings: Partial<ComputeStartConfig>): { image: string; hubUrl: string } {
  if (!settings.image) {
    throw new Error(`The ${kind} provisioner needs the compute image (compute.image, or PENGY_COMPUTE_IMAGE).`);
  }

  if (!settings.hubUrl) {
    throw new Error(`The ${kind} provisioner needs the address a started computer reaches this server at (compute.hubUrl, or PENGY_COMPUTE_HUB_URL).`);
  }

  return { image: settings.image, hubUrl: settings.hubUrl };
}

/** Registry of built-in provisioners, keyed by `compute.provisioner`. */
const BUILTIN_PROVISIONERS: Record<BuiltinProvisionerKind, BuiltinFactory> = {
  process: (_settings, local) => ({
    provisioner: new ProcessProvisioner({ command: [process.execPath, ...process.execArgv, process.argv[1]], dataRoot: join(local.dataDir, 'provisioned') }),
    hubUrl: `http://127.0.0.1:${local.port}`,
    where: 'as a process of this server'
  }),
  docker: (settings) => {
    const { image, hubUrl } = requireImageAndHubUrl('docker', settings);

    return {
      provisioner: new DockerProvisioner({
        image,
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
      hubUrl,
      where: `as a Docker container of ${image}`
    };
  },
  kubernetes: (settings) => {
    const { image, hubUrl } = requireImageAndHubUrl('kubernetes', settings);

    return {
      provisioner: new KubernetesProvisioner(
        inClusterOptions({
          image,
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
      hubUrl,
      where: `as a pod of ${image}`
    };
  }
};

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
    socketPath: settings?.socketPath ?? environment['PENGY_DOCKER_SOCKET_PATH'],
    dockerUrl: settings?.dockerUrl ?? environment['PENGY_DOCKER_URL'],
    namespace: settings?.namespace ?? environment['PENGY_COMPUTE_NAMESPACE'],
    workspaceRoot: settings?.workspaceRoot ?? environment['PENGY_COMPUTE_WORKSPACE_ROOT']
  };
}

/** Creates a built-in provisioner synchronously from the registry. */
export function createProvisioner(
  kind: BuiltinProvisionerKind,
  settings: Partial<ComputeStartConfig>,
  local: { dataDir: string; port: number }
): ProvisionerResult {
  return BUILTIN_PROVISIONERS[kind](settings, local);
}

function assertProvisionerShape(specifier: string, instance: Provisioner): void {
  const isValid =
    instance &&
    typeof instance === 'object' &&
    instance.apiVersion === 1 &&
    typeof instance.serves === 'function' &&
    typeof instance.spawn === 'function' &&
    typeof instance.status === 'function' &&
    typeof instance.stop === 'function' &&
    typeof instance.list === 'function';
  if (!isValid) {
    throw new Error(`Invalid provisioner module ${specifier}`);
  }
}

export interface LoadProvisionerOptions {
  hubConfig?: Pick<HubConfig, 'configDir' | 'modulesDir' | 'allow'>;
  bundled?: BundledModules;
  logger?: ModuleLogger;
  env?: NodeJS.ProcessEnv;
}

/** Creates a built-in provisioner or loads an external `@mempengy/hub-sdk` provisioner module via the safe module loader. */
export async function loadProvisioner(
  kind: ProvisionerKind,
  settings: Partial<ComputeStartConfig>,
  local: { dataDir: string; port: number },
  options: LoadProvisionerOptions = {}
): Promise<ProvisionerResult> {
  if (kind !== 'module') {
    return createProvisioner(kind, settings, local);
  }

  const specifier = settings.module?.trim();
  if (!specifier) {
    throw new Error('The module provisioner needs compute.module set to a package name or path.');
  }

  const hubUrl = settings.hubUrl;
  if (!hubUrl) {
    throw new Error('The module provisioner needs compute.hubUrl (or PENGY_COMPUTE_HUB_URL).');
  }

  const logger = options.logger ?? defaultLogger;
  const configDir = options.hubConfig?.configDir ?? process.cwd();
  try {
    const loaded = await loadModule(specifier, {
      kind: 'provisioner',
      configDir,
      modulesDir: options.hubConfig?.modulesDir,
      bundled: options.bundled ?? bundledModules,
      allow: options.hubConfig?.allow,
      logger
    });
    const instance = await loaded.instantiate<Provisioner>(
      resolveEnvironmentReferences(settings.options ?? {}, options.env),
      createModuleContext({ configDir, logger })
    );
    assertProvisionerShape(specifier, instance);

    return {
      provisioner: adaptModuleProvisioner(specifier, instance, { profiles: settings.profiles }),
      hubUrl,
      where: `via provisioner module ${specifier}`
    };
  } catch (error) {
    logger.error('provisioner module could not be loaded', {
      module: specifier,
      reason: error instanceof ModuleLoadError ? error.message : 'see the module'
    });
    throw new Error(`Could not load provisioner module ${specifier}`);
  }
}
