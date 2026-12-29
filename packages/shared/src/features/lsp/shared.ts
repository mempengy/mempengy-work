/** Code navigation from language servers: where a symbol is defined, and what uses it. */
import type { ContribTool, FeatureManifest } from '../../feature-api/contract';

const baseLookup: ContribTool = {
  effect: 'read',
  chats: ['code'],
  subagentRead: true,
  readsOnly: true,
  clearsTo: 'symbols',
  limits: { repeat: 'guard', rereadable: true }
};

export const lsp: FeatureManifest = {
  id: 'lsp',
  needsFilesHere: true,
  tools: {
    lsp_symbols: { ...baseLookup, codeHint: 'Use to outline a file or find symbol names when code structure matters.' },
    lsp_definition: { ...baseLookup, codeHint: 'Use to locate the declaration and type target for a symbol.' },
    lsp_references: { ...baseLookup, codeHint: 'Use before renaming or changing a signature to find calls, imports and type uses.' }
  }
};
