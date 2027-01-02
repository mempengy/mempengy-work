import { currentPlace, hostCapabilities } from '../api';
// The window's one way into `contrib/`. Everything is looked up when asked, so a feature may import core modules that import this.
// The features are handed in when the window starts (`startFeatures`), so that this file does not import them and they may import the core.
import type { ContribTab } from '@/tabs';
import { renderSurface } from '@/surface';
import type { AgentEvent, Decision, ThreadMode } from '@mempengy/shared/events';
import type { ThreadRow } from '@mempengy/shared/ipc';
import type { HostCapability } from '@mempengy/shared/places';
import { setPreviews } from './client';
import { setFeatureArtifactTypes } from './artifact-types';
import type {
  ApprovalWords,
  ClaimPartWords,
  FeatureCloudBridgeOption,
  FeaturePage,
  FeatureSettings,
  FeatureTab,
  FeatureToggle,
  GitProviderView,
  RendererFeature,
  ToolView,
  ToolWords
} from './types';

let rendererFeatures: RendererFeature[] = [];

export type HostEnvironment = 'desktop' | 'headless';

/** Returns true when a tab or feature supports the active scope (`headless` for cloud hosts, `desktop` for local). */
export function supportsHostEnvironment(environments: readonly HostEnvironment[] | undefined, isCloudScope: boolean): boolean {
  if (!environments) {
    return true;
  }

  return environments.includes(isCloudScope ? 'headless' : 'desktop');
}

function availableFeatures(capabilities = hostCapabilities.value) {
  if (!capabilities) {
    return rendererFeatures;
  }

  const isElectron = renderSurface() === 'electron';

  return rendererFeatures.filter(
    ({ manifest }) =>
      (!manifest.requiresWindow || (isElectron && Boolean(manifest.clientBridge) && capabilities.includes('clientBridge'))) &&
      supportsHostEnvironment(manifest.environments, true) &&
      (!manifest.hostCapabilities || manifest.hostCapabilities.some((capability) => capabilities.includes(capability)))
  );
}

const pages = (): FeaturePage[] => availableFeatures().flatMap((feature) => feature.pages ?? []);

export const featurePages = (mode?: ThreadMode): FeaturePage[] => (mode ? pages().filter((page) => !page.modes || page.modes.includes(mode)) : pages());

export const featurePageById = (id: string): FeaturePage | undefined => pages().find((page) => page.id === id);

const tabs = (): FeatureTab[] => availableFeatures().flatMap((feature) => feature.tabs ?? []);

export const featureTab = (kind: ContribTab['kind']): FeatureTab | undefined => tabs().find((tab) => tab.kind === kind);

/** The tab that shows an address, from the feature that can. */
export const tabForAddress = (url: string, threadId: string): ContribTab | undefined =>
  tabs()
    .find((tab) => tab.forAddress)
    ?.forAddress?.(url, threadId);

export const menuTabs = (thread?: ThreadRow, mode?: ThreadMode): FeatureTab[] => tabs().filter((tab) => tab.inMenu?.(thread, mode));

/** Whether the pane may list or reopen a tab of this kind. Only a feature tab whose `inMenu` predicate returns false can be withheld. */
export const isTabOffered = (kind: string, thread?: ThreadRow, mode?: ThreadMode): boolean => {
  const tab = featureTab(kind as ContribTab['kind']);

  return !tab?.inMenu || tab.inMenu(thread, mode);
};

export const experimentalFeatures = (capabilities: HostCapability[] | null): (FeatureToggle & { id: string })[] =>
  availableFeatures(capabilities).flatMap((feature) => (feature.experimental ? [{ ...feature.experimental, id: feature.manifest.id }] : []));

export const settingsSections = (placeId = currentPlace.value, capabilities = hostCapabilities.value): (FeatureSettings & { id: `contrib:${string}` })[] =>
  availableFeatures(capabilities).flatMap((feature) =>
    feature.settings && (!feature.experimental || feature.experimental.enabled(placeId))
      ? [{ ...feature.settings, id: `contrib:${feature.manifest.id}` as const }]
      : []
  );

/** Desktop-to-cloud bridge capabilities offered by installed features (shown per connected cloud in Settings → Clouds). */
/** Every git provider's view, in the order the features are listed. */
export const gitProviderViews = (): GitProviderView[] => rendererFeatures.flatMap((feature) => feature.gitProviders ?? []);

/** The view of one git provider, or undefined for one no feature here brings (a server of a provider only the host has). */
export const gitProviderView = (providerId: string): GitProviderView | undefined => gitProviderViews().find((view) => view.id === providerId);

export const cloudBridgeOptions = (): FeatureCloudBridgeOption[] => rendererFeatures.flatMap((feature) => (feature.cloudBridge ? [feature.cloudBridge] : []));

/** The words for a claimed part with this prefix, from the feature whose documents have such parts. */
export const featureClaimPart = (prefix: string): ClaimPartWords | undefined =>
  rendererFeatures.find((feature) => feature.claimParts?.[prefix])?.claimParts?.[prefix];

export const featureToolWords = (tool: string): ToolWords | undefined => rendererFeatures.find((feature) => feature.toolWords?.[tool])?.toolWords?.[tool];

export const featureApprovalWords = (tool: string): ApprovalWords | undefined =>
  rendererFeatures.find((feature) => feature.approvalWords?.[tool])?.approvalWords?.[tool];

export const featureToolView = (tool: string): ToolView | undefined => rendererFeatures.find((feature) => feature.toolViews?.[tool])?.toolViews?.[tool];

/** The file a feature shows in the dev preview, where no app answers. */
export async function featureFakeFile(path: string) {
  for (const feature of rendererFeatures) {
    const file = await feature.fakeFile?.(path);
    if (file) {
      return file;
    }
  }

  return undefined;
}

export const featureDemos = () => rendererFeatures.flatMap((feature) => feature.demos ?? []);

export const featureDemoEvent = (threadId: string, event: AgentEvent) => rendererFeatures.forEach((feature) => feature.onDemoEvent?.(threadId, event));

export const featureDemoAnswer = (threadId: string, decisions: Decision[]) =>
  rendererFeatures.map((feature) => feature.answerDemo?.(threadId, decisions)).find((steps) => steps !== undefined);

/** Tell the window which features there are. `startFeatures` does this, and then starts them. */
export function provideFeatures(features: RendererFeature[]) {
  rendererFeatures = features;
}

function isSupportedOnSurface(feature: RendererFeature): boolean {
  if (renderSurface() !== 'web') {
    return true;
  }

  const environments = feature.manifest.environments;
  if (environments && !environments.includes('headless')) {
    return false;
  }

  return !feature.manifest.requiresWindow;
}

export function startFeatures(features: RendererFeature[]) {
  provideFeatures(features.filter(isSupportedOnSurface));
  rendererFeatures.forEach((feature) => setFeatureArtifactTypes(feature.artifactTypes ?? {}));
  setPreviews((id) => rendererFeatures.find((feature) => feature.manifest.id === id)?.preview);
  rendererFeatures.forEach((feature) => feature.start?.());
}
