/** Pictures and pages the agent puts in the chat reply, where they stay. */
import type { ContribTool, FeatureManifest } from '../../src/feature-api/contract';

/** Nothing leaves the machine, so neither tool asks; both put what to draw beside their reply. */
const showing: ContribTool = { effect: 'internal', limits: { repeat: 'free' } };

export const visuals: FeatureManifest = {
  id: 'visuals',
  toolPrefix: 'show',
  // It serves its pages on the app's sandboxed scheme, and keeps what a chat's transcript still names.
  capabilities: ['core-stores'],
  tools: { show_image: showing, show_frame: showing },
  toolGroups: {
    visuals: {
      summary: 'a page run live in the chat reply (show_frame)',
      tools: ['show_frame'],
      guide:
        'To run a page you built from files (a library bundled locally, with its data) live in the chat reply, such as a protein viewer or an interactive plot, use show_frame: it has no network access, so bundle everything first, and it appears by itself where you call it, so never write a [[...]] marker for it (those are only for artifacts).'
    }
  }
};
