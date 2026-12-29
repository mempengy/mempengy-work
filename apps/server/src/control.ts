import { randomBytes } from 'node:crypto';
import { BusEventHub, createDatabaseState } from './state';
import { existsSync, mkdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { storageRegistry } from '@mempengy/core/storage';
import { createNodePlatform } from '@mempengy/core/platform';
import { bootCore } from './boot-core';
import { createProvisioner, provisionerSettings } from './provisioners';
import type { PersonIdentities } from '@mempengy/core/provisioning/identities';
import type { ComputeProvisioning } from '@mempengy/core/provisioning/service';
import { DEFAULT_WORKSPACE_ROOT } from '@mempengy/core/provisioning/types';
import { startHttpServer, type HttpServerOptions } from './http-server';
import type { HubConfig } from './hub/config';
import { createHubAuth } from './hub/registry';
import { theme } from '@mempengy/themes/active';
import type { Deployment } from './roles';

// The control role: the stores, the sign-in, the HTTP and WebSocket API, and the loop. Loaded only by a process that runs it.

function hubFactory(config: HubConfig | undefined, identities: PersonIdentities | undefined): HttpServerOptions['createHub'] {
  return config ? (auth) => createHubAuth({ config, auth, sessionKey: process.env['PENGY_SESSION_KEY'], identities }) : undefined;
}

/** The folders every user may work in: absolute paths, with commas between them. */
function readSharedFolders(value: string | undefined): string[] {
  const folders = (value ?? '')
    .split(',')
    .map((folder) => folder.trim())
    .filter(Boolean);
  const relativeFolder = folders.find((folder) => !isAbsolute(folder));
  if (relativeFolder) {
    throw new Error(`PENGY_SHARED_FOLDERS needs absolute paths, not "${relativeFolder}".`);
  }

  return folders;
}

/** What each user may store, when there is a Hub to say. */
function limitsOf(config: HubConfig | undefined) {
  return config?.storage;
}

/** Lets chats start a computer, when the administrator set a provisioner (Hub config `compute`, or PENGY_PROVISIONER). */
function startProvisioning(
  provisioning: ComputeProvisioning,
  { hubConfig, dataDir, port }: { hubConfig: HubConfig | undefined; dataDir: string; port: number }
) {
  const settings = provisionerSettings(hubConfig?.compute);
  const kind =
    hubConfig?.compute.provisioner !== 'none' && hubConfig?.compute.provisioner ? hubConfig.compute.provisioner : (process.env['PENGY_PROVISIONER'] ?? 'none');
  if (kind === 'none') {
    if (hubConfig && hubConfig.locations.length > 0) {
      console.warn('[mempengy-server] The Hub config lists locations, but no provisioner starts computers, so nothing delivers them.');
    }

    return;
  }

  if (kind !== 'process' && kind !== 'docker' && kind !== 'kubernetes') {
    throw new Error(`PENGY_PROVISIONER "${kind}" is not one of none, process, docker, kubernetes.`);
  }

  const policy = settings.agentMayProvision ?? process.env['PENGY_AGENT_MAY_PROVISION'] ?? 'ask';
  if (policy !== 'always' && policy !== 'ask' && policy !== 'never') {
    throw new Error('PENGY_AGENT_MAY_PROVISION must be always, ask or never.');
  }

  const { provisioner, hubUrl, where } = createProvisioner(kind, settings, { dataDir, port });
  provisioning.use(
    provisioner,
    hubUrl,
    {
      agentMayProvision: policy,
      maxRuntimesPerUser: settings.maxRuntimesPerUser ?? Number(process.env['PENGY_MAX_RUNTIMES_PER_USER'] ?? 3),
      readyTimeoutMs: (settings.readyTimeoutSec ?? 60) * 1000,
      workspaceRoot: settings.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT,
      idleExitMinutes: settings.idleExitMinutes ?? 30
    },
    {
      locations: hubConfig?.locations,
      knownAttributes: attributeNamesOf(hubConfig),
      // A process on the server's own disk keeps its files; a pod or container does unless the administrator names storage for them.
      keepsWorkspace: kind === 'process' || !!settings.backing?.['workspace']
    }
  );
  console.log(`[mempengy-server] Chats may start a computer (${policy}), ${where}.`);
}

/** Every attribute name some authenticator maps, which is what a template may name. */
function attributeNamesOf(config: HubConfig | undefined): Set<string> {
  return new Set(config?.authenticators.flatMap((authenticator) => Object.keys(authenticator.attributes)));
}

function printAccess(url: string, token: string, hubConfig: HubConfig | undefined) {
  if (hubConfig) {
    console.log(`[mempengy-server] Hub sign-in at ${hubConfig.publicUrl ?? url}/auth/login`);

    return;
  }

  console.log(`[mempengy-server] Open in browser: ${url}/?token=${token}`);
  console.log(`[mempengy-server] Dev token: ${token}`);
}

export interface ControlOptions {
  deployment: Deployment;
  hubConfig: HubConfig | undefined;
  argValue: (flag: string) => string | undefined;
}

export async function runControl({ deployment, hubConfig, argValue }: ControlOptions): Promise<void> {
  const port = Number(argValue('--port') ?? process.env['PORT'] ?? 47800);
  const host = argValue('--host') ?? process.env['HOST'] ?? '127.0.0.1';
  const dataDir = resolve(argValue('--data-dir') ?? process.env['PENGY_DATA_DIR'] ?? join(homedir(), '.mempengy-server'));
  const token = argValue('--token') ?? process.env['PENGY_SERVER_TOKEN'] ?? randomBytes(24).toString('hex');
  const staticDir = resolve(argValue('--static-dir') ?? join(process.cwd(), 'out/renderer'));

  mkdirSync(dataDir, { recursive: true });
  const blobs = await storageRegistry.openBlobStore(process.env.PENGY_BLOB_URL, { defaultDir: dataDir });
  const storageLimits = limitsOf(hubConfig);
  // With a Postgres database, sessions, pairing codes and events are shared by every server process on it.
  const { state, close: closeState } = await createDatabaseState(process.env.PENGY_DATABASE_URL, (failure) =>
    console.error(`[mempengy-server] Shared state: ${failure.message}`)
  );
  const { platform, events } = createNodePlatform({ appVersion: '0.1.0', events: new BusEventHub(state.bus) });

  const publicUrl = argValue('--public-url') ?? process.env['PENGY_PUBLIC_URL'];
  const core = await bootCore({
    dataDir,
    platform,
    events,
    blobs,
    storageLimits,
    gitPolicy: hubConfig?.git,
    publicUrl,
    providersFile: argValue('--providers') ?? process.env['PENGY_PROVIDERS_FILE'],
    allowByok: process.env.PENGY_ALLOW_BYOK === 'true',
    databaseUrl: process.env.PENGY_DATABASE_URL,
    hasLocalCompute: deployment.hasLocalCompute,
    sharedFolders: readSharedFolders(process.env['PENGY_SHARED_FOLDERS'])
  });

  const running = await startHttpServer(
    {
      token,
      handlers: core.handlers,
      events,
      blobs: core.blobs,
      storageLimits,
      handleFrameRequest: core.handleFrameRequest,
      locateWorkspaceFile: core.locateWorkspaceFile,
      handleOAuthCallback: core.handleOAuthCallback,
      desktopKeys: core.desktopKeys,
      compute: core.compute,
      isReady: core.isReady,
      roles: [...deployment.roles],
      state,
      createHub: hubFactory(hubConfig, core.provisioning.identities),
      allowByokHttp: process.env.PENGY_ALLOW_BYOK_HTTP === 'true',
      onLogout: core.clearModelAuthorizations,
      staticDir: existsSync(staticDir) ? staticDir : undefined,
      host: {
        name: process.env['PENGY_SERVER_NAME'] ?? `${theme.brand.shortName} Server`,
        mode: 'server',
        auth: hubConfig ? 'hub' : 'token',
        version: platform.appVersion,
        capabilities: core.capabilities
      }
    },
    port,
    host
  );

  console.log(`[mempengy-server] Listening at ${running.url}`);
  startProvisioning(core.provisioning, { hubConfig, dataDir, port });
  printAccess(running.url, token, hubConfig);

  console.log(`[mempengy-server] Data dir: ${dataDir}`);
  console.log(`[mempengy-server] Loaded ${Object.keys(core.handlers).length} RPC handlers`);

  const stop = async () => {
    await running.close();
    await core.shutdown();
    await closeState();
    process.exit(0);
  };

  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}
