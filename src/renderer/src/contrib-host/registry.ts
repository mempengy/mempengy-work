// The window's one way into `contrib/`. Everything is looked up when asked, so a feature may import core modules that import this.
import { rendererFeatures } from '../../../../contrib/renderer';
import type { ContribTab } from '@/tabs';
import type { AgentEvent, Decision } from '../../../shared/events';
import { setPreviews } from './client';
import { setFeatureArtifactTypes } from './artifact-types';
import type { ApprovalWords, FeatureSettings, FeatureTab, FeatureToggle, ToolView, ToolWords } from './types';

const tabs = (): FeatureTab[] => rendererFeatures.flatMap((feature) => feature.tabs ?? []);

export const featureTab = (kind: ContribTab['kind']): FeatureTab | undefined => tabs().find((tab) => tab.kind === kind);

/** The tab that shows an address, from the feature that can. */
export const tabForAddress = (url: string): ContribTab | undefined =>
  tabs()
    .find((tab) => tab.forAddress)
    ?.forAddress?.(url);

export const menuTabs = (): FeatureTab[] => tabs().filter((tab) => tab.inMenu?.());

export const experimentalFeatures = (): (FeatureToggle & { id: string })[] =>
  rendererFeatures.flatMap((feature) => (feature.experimental ? [{ ...feature.experimental, id: feature.manifest.id }] : []));

export const settingsSections = (): (FeatureSettings & { id: `contrib:${string}` })[] =>
  rendererFeatures.flatMap((feature) =>
    feature.settings && (!feature.experimental || feature.experimental.enabled())
      ? [{ ...feature.settings, id: `contrib:${feature.manifest.id}` as const }]
      : []
  );

export const featureToolWords = (tool: string): ToolWords | undefined => rendererFeatures.find((feature) => feature.toolWords?.[tool])?.toolWords?.[tool];

export const featureApprovalWords = (tool: string): ApprovalWords | undefined =>
  rendererFeatures.find((feature) => feature.approvalWords?.[tool])?.approvalWords?.[tool];

export const featureToolView = (tool: string): ToolView | undefined => rendererFeatures.find((feature) => feature.toolViews?.[tool])?.toolViews?.[tool];

export const featureDemos = () => rendererFeatures.flatMap((feature) => feature.demos ?? []);

export const featureDemoEvent = (threadId: string, event: AgentEvent) => rendererFeatures.forEach((feature) => feature.onDemoEvent?.(threadId, event));

export const featureDemoAnswer = (threadId: string, decisions: Decision[]) =>
  rendererFeatures.map((feature) => feature.answerDemo?.(threadId, decisions)).find((steps) => steps !== undefined);

export function startFeatures() {
  rendererFeatures.forEach((feature) => setFeatureArtifactTypes(feature.artifactTypes ?? {}));
  setPreviews((id) => rendererFeatures.find((feature) => feature.manifest.id === id)?.preview);
  rendererFeatures.forEach((feature) => feature.start?.());
}
