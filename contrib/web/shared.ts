/** Searching the web and reading pages, without driving the browser. */
import type { ContribTool, FeatureManifest } from '../../src/feature-api/contract';

/** The researcher helper gets both, and any sub-agent that only reads may use them. */
const reading: ContribTool = { effect: 'web', subagentRead: true, forResearch: true, limits: { repeat: 'guard', rereadable: true } };

export const web: FeatureManifest = {
  id: 'web',
  // The search provider and its key are settings the app keeps for every feature.
  capabilities: ['core-stores', 'agent-extension'],
  tools: { web_search: reading, web_fetch: reading }
};
