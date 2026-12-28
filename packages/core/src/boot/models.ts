import { join } from 'node:path';
import { Cluster, Synced } from '../cluster';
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
import { Changed } from '../changes';
import { scopeStoreToOwner } from '../owned-stores';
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

/** The sandbox, the settings, the model providers and the database: what everything else is built on. */
export function createModels(
  paths: AppPaths,
  shutdown: Shutdown,
  { estimateDatabaseBytes, openFeature, appDb, threads, notifications }: Library,
  mainFeatures: readonly MainFeature[],
  platform: ModelsPlatform = defaultModelsPlatform()
) {
  const { cipher, openExternal } = platform;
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
  const builtinProviders = [...createBuiltinProviders(), ...mainFeatures.flatMap((feature) => feature.providers?.() ?? []), ...(platform.providers ?? [])];
  // One settings store per user on a Hub; the local user's is the plain config directory.
  const { store: settings } = scopeStoreToOwner(
    paths.config,
    (dir) => {
      const opened = new Settings(
        dir,
        cipher,
        () => ({ available: sandbox.isAvailable(), label: sandbox.availableLabel() }),
        () => builtinProviders.map((provider) => provider.meta)
      );
      opened.sessionModel = platform.lent?.sessionModel;
      opened.sessionVariant = platform.lent?.sessionVariant;

      return opened;
    },
    () => new Changed(),
    cluster && { synced: new Synced(cluster, 'settings') }
  );
  // oxlint-disable-next-line prefer-const -- read by a callback that may run before the store exists, which a const would not allow
  let usage: UsageStore | undefined;
  const providers = new ProviderRegistry(settings, {
    providers: builtinProviders,
    fetch: createRejectedRequestFetch(join(paths.history, 'rejected-requests')),
    callbacksFor: (provider, model) => (usage ? [usage.recorder(provider, model)] : [])
  });
  const providerAuth = new ProviderAuthManager(settings, providers, { openExternal });
  shutdown.add('sign-in', () => providerAuth.cancel());
  providers.onUsage((limits) => broadcast('providers:usage', limits));
  providerAuth.onStateChange((state) => broadcast('providers:authState', state));
  const transcripts = new TranscriptStore(appDb, threads);
  shutdown.add('transcripts', () => transcripts.flushAll());
  const usageStore = new UsageStore(appDb);
  usage = usageStore;

  return { cluster, cipher, sandbox, settings, providers, providerAuth, estimateDatabaseBytes, openFeature, appDb, threads, transcripts, usageStore, leases };
}

export type Models = ReturnType<typeof createModels>;
