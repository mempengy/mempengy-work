import { type PublicSettings, type SearchProviderId, SEARCH_PROVIDERS } from '../../shared/ipc';
import type { Preferences } from './preferences';
import type { ProviderCatalog } from './provider-catalog';
import { searchSecret, type SecretStore } from './secrets';
import type { Stored } from './stored';

export interface PublicParts {
  stored: Stored;
  secrets: SecretStore;
  catalog: ProviderCatalog;
  preferences: Preferences;
  sandbox: { available: boolean; label: string | null };
}

/** What the window is shown of the settings. Every field is named, so a new one in the file stays here until it is added on purpose. */
export function publicSettings({ stored, secrets, catalog, preferences, sandbox }: PublicParts): PublicSettings {
  const providers = catalog.builtins();

  return {
    providers,
    keys: Object.fromEntries([...providers, ...stored.customProviders].map(({ id }) => [id, secrets.has(id)])),
    authStatus: catalog.authStatus(),
    ollamaUrl: stored.ollamaUrl,
    customProviders: stored.customProviders,
    models: stored.models,
    activeModel: stored.activeModel,
    helperModels: stored.helperModels,
    orchestrator: stored.orchestrator,
    workspace: stored.workspace,
    recents: stored.recents,
    contextLimits: stored.contextLimits,
    activeVariants: stored.activeVariants,
    permissionMode: stored.permissionMode,
    sandbox: stored.sandbox,
    computerAccess: preferences.computerAccess,
    instructions: stored.instructions,
    profile: stored.profile,
    huddleBudget: stored.huddleBudget,
    maxParallelAgents: stored.maxParallelAgents,
    huddleEnabled: stored.huddleEnabled,
    huddleHatch: stored.huddleHatch,
    huddleHatchLimit: stored.huddleHatchLimit,
    huddleThreadLimit: preferences.huddleThreadLimit,
    huddleDepthLimit: preferences.huddleDepthLimit,
    onboarded: stored.onboarded,
    search: {
      provider: stored.searchProvider,
      searxngUrl: stored.searxngUrl,
      keys: Object.fromEntries(SEARCH_PROVIDERS.map(({ id }) => [id, secrets.has(searchSecret(id))])) as Record<SearchProviderId, boolean>
    },
    sandboxAvailable: sandbox.available,
    sandboxLabel: sandbox.label,
    encryptionAvailable: secrets.isAvailable
  };
}
