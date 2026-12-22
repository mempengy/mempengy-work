// The window's one way into `contrib/`. Everything is looked up when asked, so a feature may import core modules that import this.
import { rendererFeatures } from '../../../../contrib/renderer';
import type { ContribTab } from '@/tabs';
import type { FeatureSettings, FeatureTab, ToolView, ToolWords } from './types';

const tabs = (): FeatureTab[] => rendererFeatures.flatMap((f) => f.tabs ?? []);

export const featureTab = (kind: ContribTab['kind']): FeatureTab | undefined => tabs().find((t) => t.kind === kind);

export const menuTabs = (): FeatureTab[] => tabs().filter((t) => t.inMenu?.());

export const settingsSections = (): (FeatureSettings & { id: `contrib:${string}` })[] =>
  rendererFeatures.flatMap((f) => (f.settings ? [{ ...f.settings, id: `contrib:${f.manifest.id}` as const }] : []));

export const featureToolWords = (tool: string): ToolWords | undefined => rendererFeatures.find((f) => f.toolWords?.[tool])?.toolWords?.[tool];

export const featureToolView = (tool: string): ToolView | undefined => rendererFeatures.find((f) => f.toolViews?.[tool])?.toolViews?.[tool];

export const previewOf = (feature: string) => rendererFeatures.find((f) => f.manifest.id === feature)?.preview;

export const startFeatures = () => rendererFeatures.forEach((f) => f.start?.());
