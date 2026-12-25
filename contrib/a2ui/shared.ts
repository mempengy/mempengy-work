/** Visual surfaces (a2ui): small themed panels shown in the chat reply, and standalone ones the user opens in a tab and iterates on. */
import type { ContribTool, FeatureManifest } from '../../src/feature-api/contract';

const changing: ContribTool = { effect: 'internal', category: 'artifact', limits: { repeat: 'guard', changes: true } };

export const a2ui: FeatureManifest = {
  id: 'a2ui',
  // It reads and writes the chats' documents, signed and guarded like the other agents' writes.
  capabilities: ['core-stores'],
  artifactKinds: ['a2ui'],
  tools: {
    a2ui_create: changing,
    a2ui_update: changing,
    a2ui_show: { effect: 'internal', category: 'artifact', chatView: true, limits: { repeat: 'free' } }
  },
  toolGroups: {
    a2ui: {
      summary: 'small UI panels (a2ui): stats, tables and forms in the reply, or a standalone screen',
      tools: ['a2ui_create', 'a2ui_show', 'a2ui_update'],
      guide:
        'Show small contextual visualizations (KPI stat grids, comparison cards, compact tables, progress bars, status panels, small interactive widgets) with validated a2ui tools instead of fenced code: call a2ui_show to render one directly in your chat reply (keep it small, at most a handful of components, and reserve it for visuals that support the surrounding text), and for a visual that belongs inside a written deliverable create it with a2ui_create and link it on its own line in the doc with [[a2ui:<id>|<title>]]. Never emit a fenced ```a2ui JSON code block; the renderer no longer supports inline blocks. For a standalone structured visual artifact (wireframe, dashboard, form, settings screen, or interactive widget that matches the app theme)\u2014or any visual that is the deliverable itself, is larger than a handful of components, or the user will iterate on\u2014create it with a2ui_create (update with a2ui_update) and link it on its own line in a doc with [[a2ui:<id>|<title>]]; never duplicate the same visual as both a chat visual and an artifact. Use a2ui_show for small themed stats and tables.'
    }
  }
};

declare module '../../src/shared/artifact-kinds' {
  interface FeatureArtifactKinds {
    a2ui: true;
  }
}
