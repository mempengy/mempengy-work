import type { MainFeature } from '../../src/main/contrib-host/types';
import { LspService } from './service';
import { lsp } from './shared';
import { lspTools } from './tools';

export const lspMain: MainFeature = {
  manifest: lsp,
  setup(context) {
    // One server per project and language, started when first needed and stopped when idle.
    const service = new LspService({ spawn: context.spawnIsolated });

    return { tools: () => lspTools(service, context), onQuit: () => service.dispose() };
  }
};
