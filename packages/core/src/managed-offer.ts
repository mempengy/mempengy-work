// The models the operator provides, as each user's settings hold them.
import type { ModelProvider, ProviderModelEntry } from './agent/providers/types';
import type { Settings } from './settings';

export type OfferedProvider = Pick<ModelProvider, 'meta'> & { listModels(): Promise<ProviderModelEntry[]> };

/**
 * The operator's models, as their providers list them now. Saved only when they differ from what the user's settings hold. With
 * `isOnlyFilling`, for settings opened with nobody signed in, a list the user already holds is left and a failure is not fatal.
 */
export async function offerManagedModels(settings: Settings, managedProviders: readonly OfferedProvider[], { isOnlyFilling = false } = {}): Promise<void> {
  for (const provider of managedProviders) {
    const isHeld = settings.public().models.some((model) => model.provider === provider.meta.id);
    if (isOnlyFilling && isHeld) {
      continue;
    }

    const available = await provider.listModels().catch((error: unknown) => {
      if (!isOnlyFilling) {
        throw error;
      }

      console.warn(`[models] Could not list ${provider.meta.id} yet:`, error);

      return [];
    });
    if (isOnlyFilling && !available.length) {
      continue;
    }

    const current = settings
      .public()
      .models.filter((model) => model.provider === provider.meta.id)
      .map(({ id, name, contextWindow, modalities }) => ({ id, name, contextWindow, modalities }));
    const normalized = available.map(({ id, name, contextWindow, modalities }) => ({ id, name, contextWindow, modalities }));
    if (JSON.stringify(current) !== JSON.stringify(normalized)) {
      settings.setProviderModels(provider.meta.id, available);
    }
  }
}
