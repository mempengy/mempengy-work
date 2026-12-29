import type { MainFeature } from '@mempengy/feature-api/main';
import { LspService } from './service';
import { lsp } from '@mempengy/shared/features/lsp/shared';
import { lspTools } from './tools';

export const lspMain: MainFeature = {
  manifest: lsp,
  setup(context) {
    // One server per project and language, started when first needed and stopped when idle.
    const service = new LspService({ spawn: context.spawnIsolated });

    // No `isBusy`: a server holds only what it read from the project, and is started again when next asked.
    return { tools: () => lspTools(service, context), onQuit: () => service.dispose() };
  }
};
