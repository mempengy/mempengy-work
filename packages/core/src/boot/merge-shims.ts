// MERGE: stand-ins for what other branches add. Each says what replaces it; delete this file once none is left.
import type { ProviderAuthManager, ProviderRegistry } from '../agent/providers';
import { createFeatureHost, type HostDeps } from '../contrib-host/host';
import type { MainFeature } from '../contrib-host/types';
import type { Settings } from '../settings';
import type { SkillStore } from '../skills';
import type { FeatureDb, FeatureMigrations, OpenFeatureDatabase } from '../contrib-host/feature-database';

/** MERGE: `settings.reload()` (settings/index.ts). Reads the files again into the instance everything already holds. */
export function reloadSettings(settings: Settings, readAgain: () => Settings): void {
  const reloadable = settings as Settings & { reload?: () => void };
  if (reloadable.reload) {
    reloadable.reload();

    return;
  }

  const fresh = readAgain() as unknown as Record<string, unknown> & { secrets: { onSaved: () => void } };
  fresh.secrets.onSaved = () => settings.persisted.emit();
  for (const part of ['stored', 'secrets', 'catalog', 'preferences']) {
    Reflect.set(settings, part, fresh[part]);
  }

  settings.changed.emit();
}

/**
 * MERGE: `skills.forUser(host)` (skills.ts). The same folder, change notice, records and staged installs, with one user's workspace
 * and disabled skills. Everything not given here is read from the shared store through the prototype.
 */
export function skillsForUser(
  shared: SkillStore,
  host: { getWorkspace: () => string | null; getDisabled: () => string[]; setDisabled: (ids: string[]) => void }
): SkillStore {
  const sharing = shared as SkillStore & { forUser?: (user: typeof host) => SkillStore };
  if (sharing.forUser) {
    return sharing.forUser(host);
  }

  return Object.assign(Object.create(shared) as SkillStore, host);
}

/** MERGE: `providers.dispose()` and `providerAuth.dispose()` (agent/providers). */
export async function disposeProviders(providers: ProviderRegistry, providerAuth: ProviderAuthManager): Promise<void> {
  const disposableAuth = providerAuth as ProviderAuthManager & { dispose?: () => void | Promise<void> };
  await (disposableAuth.dispose ? disposableAuth.dispose() : providerAuth.cancel());
  await (providers as ProviderRegistry & { dispose?: () => void | Promise<void> }).dispose?.();
}

/** MERGE: `providerAuth.isBusy()` (agent/providers/auth/manager.ts). */
export function isSigningIn(providerAuth: ProviderAuthManager, providerIds: string[]): boolean {
  const reporting = providerAuth as ProviderAuthManager & { isBusy?: () => boolean };

  return reporting.isBusy?.() ?? providerIds.some((providerId) => providerAuth.getState(providerId).status === 'pending');
}

/** MERGE: `createFeatureDatabases(open)` (contrib-host). Each feature's database is opened once, whoever asks, and closed with the app. */
export function shareFeatureDatabases(open: OpenFeatureDatabase) {
  const opened = new Map<string, Promise<FeatureDb<unknown>>>();
  // Each user's host adds owner columns to the tables it opens: two at once would add one twice.
  let lastSetUp: Promise<unknown> = Promise.resolve();

  const openShared = <Schema>(featureId: string, migrations: FeatureMigrations): Promise<FeatureDb<Schema>> => {
    let database = opened.get(featureId);
    if (!database) {
      database = open(featureId, migrations).catch((error: unknown) => {
        opened.delete(featureId);
        throw error;
      });
      opened.set(featureId, database);
    }

    // A host closes what it opened: the shared connection stays until the app closes.
    return database.then((shared) => ({ ...shared, close: async () => undefined }) as FeatureDb<Schema>);
  };

  return {
    /** MERGE: `createFeatureHost(features, { ...deps, ownerId, databases })`. Call inside the user's container. */
    createHost: (features: readonly MainFeature[], deps: Omit<HostDeps, 'openDatabase'>) => {
      const host = lastSetUp.then(() => createFeatureHost(features, { ...deps, openDatabase: openShared }));
      lastSetUp = host.catch(() => undefined);

      return host;
    },
    async close(): Promise<void> {
      for (const database of opened.values()) {
        await database.then((shared) => shared.close()).catch((error: unknown) => console.warn('[contrib] closing a database failed:', error));
      }

      opened.clear();
    }
  };
}

export type SharedFeatureDatabases = ReturnType<typeof shareFeatureDatabases>;

/** MERGE: `host.isBusy()` (contrib-host). Until it lands no feature can say it has work under way. */
export function isFeatureBusy(host: object): boolean {
  return (host as { isBusy?: () => boolean }).isBusy?.() ?? false;
}
