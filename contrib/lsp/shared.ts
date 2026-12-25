/** Code navigation from language servers: where a symbol is defined, and what uses it. */
import type { ContribTool, FeatureManifest } from '../../src/feature-api/contract';

const lookup: ContribTool = {
  effect: 'read',
  chats: ['code'],
  subagentRead: true,
  readsOnly: true,
  clearsTo: 'symbols',
  limits: { repeat: 'guard', rereadable: true }
};

export const lsp: FeatureManifest = {
  id: 'lsp',
  tools: { lsp_symbols: lookup, lsp_definition: lookup, lsp_references: lookup }
};
