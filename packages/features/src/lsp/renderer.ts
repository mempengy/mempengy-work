import type { RendererFeature } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/lsp/copy';
import { lsp } from '@mempengy/shared/features/lsp/shared';

export const lspRenderer: RendererFeature = {
  manifest: lsp,
  toolWords: {
    lsp_symbols: [...copy.symbols],
    lsp_definition: [...copy.definition, (arg) => arg('symbol') || copy.unnamedSymbol],
    lsp_references: [...copy.references, (arg) => arg('symbol') || copy.unnamedSymbol]
  }
};
