import type { PublicSettings } from '@mempengy/shared/ipc';
import type { Preferences } from './preferences';
import type { ProviderCatalog } from './provider-catalog';
import type { SecretStore } from './secrets';
import type { Stored } from './stored';

export interface PublicParts {
  stored: Stored;
  secrets: SecretStore;
  catalog: ProviderCatalog;
  preferences: Preferences;
  sandbox: { available: boolean; label: string | null };
}

/** What the window is shown of the settings. Every field is named, so a new one in the file stays here until it is added on purpose. */
export function publicSettings({ stored, secrets, catalog, sandbox }: PublicParts): PublicSettings {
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
    instructions: stored.instructions,
    profile: stored.profile,
    maxParallelAgents: stored.maxParallelAgents,
    onboarded: stored.onboarded,
    sandboxAvailable: sandbox.available,
    sandboxLabel: sandbox.label,
    encryptionAvailable: secrets.isAvailable
  };
}
