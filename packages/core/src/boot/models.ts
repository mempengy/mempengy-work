import { join } from 'node:path';
import { Cluster } from '../cluster';
import { nodeIdIn, RunLeases } from '../run-leases';
import type { MainFeature } from '../contrib-host/types';
import { ProviderAuthManager, ProviderRegistry, createBuiltinProviders, type ModelProvider } from '../agent/providers';
import { createRejectedRequestFetch } from '../agent/providers/rejected-requests';
import { tryElectron } from '../ipc/electron-ui';
import type { Library } from './library';
import type { AppPaths } from '../paths';
import { createNodeCipher } from '../platform/node-platform';
import { broadcast } from '../push';
import { SandboxManager } from '../sandbox';
import { Settings, type Cipher } from '../settings';
import { runAsOwner } from '../ownership';
import { ownerDirectory } from '../owned-stores';
import { disposeProviders, reloadSettings } from './merge-shims';
import type { Shutdown } from '../shutdown';
import { toolSetup } from '../tool-setup';
import { TranscriptStore } from '../transcript-store';
import { UsageStore } from '../usage';

export interface ModelsPlatform {
  cipher: Cipher;
  openExternal(url: string): void;
  providers?: ModelProvider[];
  /** What the chat being worked on was lent. Every user's settings are given it when they are opened, since each user has their own. */
  lent?: Pick<Settings, 'sessionModel' | 'sessionVariant'>;
}

function defaultModelsPlatform(): ModelsPlatform {
  const electron = tryElectron();
  if (!electron) {
    return { cipher: createNodeCipher(), openExternal: () => undefined };
  }

  const { safeStorage, shell } = electron;

  return {
    cipher: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plainText: string) => safeStorage.encryptString(plainText).toString('base64'),
      decrypt: (encryptedText: string) => safeStorage.decryptString(Buffer.from(encryptedText, 'base64'))
    },
    openExternal: (url: string) => void shell.openExternal(url)
  };
}

/** What the whole process shares: the sandbox, the database and what is kept about chats. Nothing here is one user's. */
export function createProcessModels(
  paths: AppPaths,
  shutdown: Shutdown,
  { estimateDatabaseBytes, openFeature, appDb, threads, notifications }: Library,
  platform: ModelsPlatform = defaultModelsPlatform()
) {
  // Who runs a chat. The name is kept in the config folder, so a restarted server takes back the chats it was running.
  // Servers that share a configuration folder (replicas on one volume) must not share a name: each sets its own.
  const leases = new RunLeases(appDb, { holderId: process.env['PENGY_NODE_ID']?.trim() || nodeIdIn(join(paths.config, 'node-id')) });
  // With a database that carries messages between processes, the servers on it show each other's chats and pass requests to whoever runs one.
  const cluster = notifications
    ? new Cluster(appDb, notifications, { nodeId: leases.holderId, onFailure: (failure) => console.warn(`[cluster] ${failure.message}`) })
    : undefined;
  if (cluster) {
    threads.joinCluster(cluster);
    shutdown.add('cluster', async () => {
      await cluster.close();
      await notifications?.close();
    });
  }

  // Commands may read `shared` (their workspace, the skills copy) and nothing under `private` or feature caches.
  const sandbox = new SandboxManager({ denyReadPaths: [paths.private, join(paths.cache, 'contrib')], toolSetup: toolSetup(paths.cache, paths.skillsMirror) });
  shutdown.add('sandbox', () => sandbox.dispose());
  const transcripts = new TranscriptStore(appDb, threads);
  shutdown.add('transcripts', () => transcripts.flushAll());
  const usageStore = new UsageStore(appDb);
  const { cipher } = platform;

  return { platform, cluster, cipher, sandbox, estimateDatabaseBytes, openFeature, appDb, threads, transcripts, usageStore, leases };
}

export type ProcessModels = ReturnType<typeof createProcessModels>;

/** A user's settings, read from their own folder. The local user's is the plain config directory. */
function openSettings(paths: AppPaths, { cipher, sandbox, platform }: ProcessModels, ownerId: string, providers: ModelProvider[]): Settings {
  const settings = new Settings(
    ownerDirectory(paths.config, ownerId),
    cipher,
    () => ({ available: sandbox.isAvailable(), label: sandbox.availableLabel() }),
    () => providers.map((provider) => provider.meta)
  );
  settings.sessionModel = platform.lent?.sessionModel;
  settings.sessionVariant = platform.lent?.sessionVariant;

  return settings;
}

/** One user's settings, model providers and sign-ins. */
export function createUserModels(
  paths: AppPaths,
  processModels: ProcessModels,
  { ownerId, mainFeatures, cleanup }: { ownerId: string; mainFeatures: readonly MainFeature[]; cleanup: Shutdown }
) {
  const { platform, usageStore } = processModels;
  // Built-in and feature providers keep what they last heard of an account, so each user gets their own. Managed ones are shared.
  const builtinProviders = [...createBuiltinProviders(), ...mainFeatures.flatMap((feature) => feature.providers?.() ?? []), ...(platform.providers ?? [])];
  const settings = openSettings(paths, processModels, ownerId, builtinProviders);
  const providers = new ProviderRegistry(settings, {
    providers: builtinProviders,
    fetch: createRejectedRequestFetch(join(paths.history, 'rejected-requests')),
    callbacksFor: (provider, model) => [usageStore.recorder(provider, model)]
  });
  const providerAuth = new ProviderAuthManager(settings, providers, { openExternal: platform.openExternal });
  cleanup.add('providers', () => disposeProviders(providers, providerAuth));
  // Said as this user, whichever request or timer it was that heard it, so it reaches their windows only.
  cleanup.add(
    'usage notices',
    providers.onUsage((limits) => runAsOwner(ownerId, () => broadcast('providers:usage', limits)))
  );
  cleanup.add(
    'sign-in notices',
    providerAuth.onStateChange((state) => runAsOwner(ownerId, () => broadcast('providers:authState', state)))
  );
  const reload = () => reloadSettings(settings, () => openSettings(paths, processModels, ownerId, builtinProviders));

  return { settings, providers, providerAuth, reloadSettings: reload };
}

export type Models = ProcessModels & ReturnType<typeof createUserModels>;
