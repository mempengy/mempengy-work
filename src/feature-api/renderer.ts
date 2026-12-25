/**
 * What the window half of a feature may use from the core. This file only re-exports, so the core can move any of it as long as it
 * keeps these names. The parts in `@/components/ui/` are open as they are. A feature imports from here and from nowhere else in
 * `src/`, unless its manifest declares capabilities. Add to it deliberately, one name at a time.
 */

// Describing a feature.
export type {
  FeatureArtifactType,
  FeatureSettings,
  FeatureTab,
  FeatureToggle,
  RendererFeature,
  ToolView,
  ToolViewProps,
  ToolWords
} from '../renderer/src/contrib-host/types';

// Talking to the main half.
export { contribClient, onContribEvent } from '../renderer/src/contrib-host/client';

// Tabs.
export type { BodyProps, RunInfo, TabInfo } from '../renderer/src/components/rightpane/tab-def';
export { openTab } from '../renderer/src/tabs';
export type { ContribTab } from '../renderer/src/tabs';

// Drawing.
export { cn } from '../renderer/src/lib/utils';
