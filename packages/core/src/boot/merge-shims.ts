// MERGE: stand-ins for what other branches add. Each says what replaces it; delete this file once none is left.
import type { ProviderAuthManager, ProviderRegistry } from '../agent/providers';
import type { Settings } from '../settings';
import type { SkillStore } from '../skills';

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
