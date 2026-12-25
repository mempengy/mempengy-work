import type { RendererFeature } from '../../src/feature-api/renderer';
import { copy } from './copy';
import { lsp } from './shared';

export const lspRenderer: RendererFeature = {
  manifest: lsp,
  toolWords: {
    lsp_symbols: [...copy.symbols],
    lsp_definition: [...copy.definition, (arg) => arg('symbol') || copy.unnamedSymbol],
    lsp_references: [...copy.references, (arg) => arg('symbol') || copy.unnamedSymbol]
  }
};
