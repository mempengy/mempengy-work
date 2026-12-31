import type { mainFeatures } from '@mempengy/features/main';

/** The features that work with no window of their own. */
export function headlessFeaturesOf(features: typeof mainFeatures): typeof mainFeatures {
  return features.filter((feature) => {
    const environments = feature.manifest.environments;
    if (environments && !environments.includes('headless')) {
      return false;
    }

    return !feature.manifest.requiresWindow || Boolean(feature.manifest.clientBridge);
  });
}
