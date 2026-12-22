import { tool } from 'langchain';
import { z } from 'zod';
import { foldersOf, rootFor } from '../../src/main/agent/roots';
import type { ToolConfig } from '../../src/main/agent/tools/tool-helpers';
import { inWorkspace } from '../../src/main/agent/workspace-path';
import type { CodeGraphService } from './service';

/** Questions about how a project's code fits together, answered from its code graph. Read-only; off unless the user turned CodeGraph on. */
export function codegraphTools(graph: CodeGraphService) {
  return [
    tool(
      async (input: { query: string; path?: string }, cfg: ToolConfig): Promise<string> => {
        try {
          const main = cfg?.configurable?.workspace;
          if (!main) {
            return 'Error: This chat has no working folder.';
          }

          // Only the folder itself picks the index: a path inside it is checked, then the whole project is asked about.
          const at = rootFor(main, foldersOf(cfg), input.path);
          if (input.path && at.path) {
            inWorkspace(at.root, at.path);
          }

          const text = await graph.explore(at.root, input.query);

          return at.added ? `[Paths below are relative to ${at.root}.]\n${text}` : text;
        } catch (e) {
          return `Error: ${e instanceof Error ? e.message : String(e)}`;
        }
      },
      {
        name: 'codegraph_explore',
        description:
          'Answer a question about how the project\'s code works from a pre-built graph of its symbols and calls: "how does X work", "how does X reach Y", "who calls Z", "what breaks if I change Z". One call returns the relevant source, grouped by file, the call paths between the symbols (including callbacks and interface-to-implementation hops that search cannot follow) and the code that depends on them, with the tests that cover it. Name the files or symbols you care about in the query. Use it before reading many files by hand; use search for an exact text or regular expression. The answer can be long, so ask about one area at a time. The first call in a project builds the index and may say it is still working: use search meanwhile.',
        schema: z.object({
          query: z
            .string()
            .min(1)
            .describe('A question or the names of the symbols and files to explore, e.g. "how does a chat message reach the model" or "who calls toolSetup".'),
          path: z.string().optional().describe('A file or folder inside an added folder, to ask about that folder instead of the main project.')
        })
      }
    )
  ];
}
