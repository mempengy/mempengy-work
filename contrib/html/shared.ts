/** HTML canvases (html): freeform mockups and prototypes the user opens in a tab, sandboxed, with version history. */
import type { ContribTool, FeatureManifest } from '../../src/feature-api/contract';

const changing: ContribTool = { effect: 'internal', category: 'artifact', limits: { repeat: 'guard', changes: true } };

export const html: FeatureManifest = {
  id: 'html',
  // It reads and writes the chats' documents, signed and guarded like the other agents' writes.
  capabilities: ['core-stores'],
  artifactKinds: ['html'],
  tools: { html_create: changing, html_update: changing },
  toolGroups: {
    html: {
      summary: 'HTML mockups and prototypes the user opens in a tab',
      tools: ['html_create', 'html_update'],
      guide:
        'For a bespoke, freeform visual design or interactive prototype (custom landing page, brand exploration, custom CSS/gradients/SVGs, interactive vanilla JS), create a Canvas with html_create (update with html_update; inline all CSS, SVG, and JS with no external URLs or CDNs) and link it on its own line in a doc with [[html:<id>|<title>]]. Use html_create for a design the user will keep and iterate on.'
    }
  }
};

declare module '../../src/shared/artifact-kinds' {
  interface FeatureArtifactKinds {
    html: true;
  }
}
