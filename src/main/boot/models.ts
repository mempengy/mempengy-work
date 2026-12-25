import { safeStorage, shell } from 'electron';
import { join } from 'node:path';
import { mainFeatures } from '../../../contrib/main';
import { ProviderAuthManager, ProviderRegistry, createBuiltinProviders } from '../agent/providers';
import { createRejectedRequestFetch } from '../agent/providers/rejected-requests';
import { ThreadStore } from '../db';
import { openAppDb } from '../migrations';
import type { AppPaths } from '../paths';
import { broadcast } from '../push';
import { SandboxManager } from '../sandbox';
import { Settings } from '../settings';
import type { Shutdown } from '../shutdown';
import { toolSetup } from '../tool-setup';
import { TranscriptStore } from '../transcript-store';
import { UsageStore } from '../usage';

/** The sandbox, the settings, the model providers and the database: what everything else is built on. */
export function createModels(paths: AppPaths, shutdown: Shutdown) {
  const cipher = {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plainText: string) => safeStorage.encryptString(plainText).toString('base64'),
    decrypt: (encryptedText: string) => safeStorage.decryptString(Buffer.from(encryptedText, 'base64'))
  };
  // Commands may read `shared` (their workspace, the skills copy) and nothing under `private` or feature caches.
  const sandbox = new SandboxManager({ denyReadPaths: [paths.private, join(paths.cache, 'contrib')], toolSetup: toolSetup(paths.cache, paths.skillsMirror) });
  shutdown.add('sandbox', () => sandbox.dispose());
  const builtinProviders = [...createBuiltinProviders(), ...mainFeatures.flatMap((feature) => feature.providers?.() ?? [])];
  const settings = new Settings(
    paths.config,
    cipher,
    () => ({ available: sandbox.isAvailable(), label: sandbox.availableLabel() }),
    () => builtinProviders.map((provider) => provider.meta)
  );
  // oxlint-disable-next-line prefer-const -- read by a callback that may run before the store exists, which a const would not allow
  let usage: UsageStore | undefined;
  const providers = new ProviderRegistry(settings, {
    providers: builtinProviders,
    fetch: createRejectedRequestFetch(join(paths.history, 'rejected-requests')),
    callbacksFor: (provider, model) => (usage ? [usage.recorder(provider, model)] : [])
  });
  const providerAuth = new ProviderAuthManager(settings, providers, { openExternal: (url) => void shell.openExternal(url) });
  shutdown.add('sign-in', () => providerAuth.cancel());
  providers.onUsage((limits) => broadcast('providers:usage', limits));
  providerAuth.onStateChange((state) => broadcast('providers:authState', state));
  const db = openAppDb(paths.db);
  shutdown.add('database', () => db.close());
  const threads = new ThreadStore(db);
  const transcripts = new TranscriptStore(db, threads);
  shutdown.add('transcripts', () => transcripts.flushAll());
  const usageStore = new UsageStore(db);
  usage = usageStore;

  return { cipher, sandbox, settings, providers, providerAuth, db, threads, transcripts, usageStore };
}

export type Models = ReturnType<typeof createModels>;
