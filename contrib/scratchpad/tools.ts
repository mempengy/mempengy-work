import { tool } from 'langchain';
import { z } from 'zod';
import { safe, threadOf, type ToolConfig } from '../../src/main/agent/tools/tool-helpers';
import type { FeatureContext } from '../../src/main/contrib-host/types';
import { scratchpadContract } from './shared';
import type { ScratchpadStore } from './store';

export function scratchpadTools(store: ScratchpadStore, context: FeatureContext) {
  const owner = (cfg: ToolConfig | undefined) => threadOf(cfg, context.resourceIdOf);

  return [
    tool(
      safe((_: object, cfg) => store.read(owner(cfg)) || 'The scratchpad is empty.'),
      {
        name: 'scratchpad_read',
        description: "Read this chat's scratchpad, a short note that you and the user both edit.",
        schema: z.object({})
      }
    ),
    tool(
      safe(({ text }: { text: string }, cfg) => {
        const threadId = owner(cfg);
        store.writeByAgent(threadId, text);
        context.push(scratchpadContract, 'changed', { threadId, text });

        return 'Saved.';
      }),
      {
        name: 'scratchpad_write',
        description: "Replace the text of this chat's scratchpad. Read it first so you keep what the user wrote.",
        schema: z.object({ text: z.string().max(20_000).describe('The whole new text.') })
      }
    )
  ];
}
