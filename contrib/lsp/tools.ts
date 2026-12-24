import { tool } from 'langchain';
import { z } from 'zod';
import type { FeatureContext } from '../../src/main/contrib-host/types';
import { inWorkspace, relativeTo } from '../../src/main/agent/workspace-path';
import { foldersOf, rootFor } from '../../src/main/agent/roots';
import type { ToolConfig } from '../../src/main/agent/tools/tool-helpers';
import type { LspService, Place } from './service';

/** What the outline needs of the app's code search. */
type Search = Pick<FeatureContext, 'astGrep'>;

const errorText = (e: unknown) => `Error: ${e instanceof Error ? e.message : String(e)}`;
const SYMBOL_LIMIT = 80;
const REF_LIMIT = 100;

const root = (cfg: ToolConfig): string => {
  const workspace = cfg?.configurable?.workspace;
  if (!workspace) {
    throw new Error('This chat has no working folder.');
  }

  return workspace;
};

/** The folder a call is about, from its path, and a note when the answer's paths are relative to an added folder. */
const at = (cfg: ToolConfig, path?: string) => {
  const found = rootFor(root(cfg), foldersOf(cfg), path);

  return { root: found.root, path: path ? found.path : undefined, note: found.added ? `[Paths below are relative to ${found.root}.]\n` : '' };
};

const show = (place: Place) => `${place.path}:${place.line}${place.text ? `  ${place.text}` : ''}`;

/** The outline from the syntax tree, for languages no server here knows. Null when that cannot be had either. */
async function astOutline(search: Search, workspace: string, path: string) {
  const ast = await search.astGrep();

  return ast ? ast.outline(workspace, relativeTo(workspace, inWorkspace(workspace, path))) : null;
}

type Outline = NonNullable<Awaited<ReturnType<typeof astOutline>>>;

function formatOutline(outline: Outline, path: string | undefined): string {
  if (!outline.length) {
    return `No symbols found in ${path}.`;
  }

  const rows = outline.slice(0, SYMBOL_LIMIT).map((symbol) => `${symbol.line}\t${symbol.kind}\t${symbol.name}`);

  return `${rows.join('\n')}${outline.length > SYMBOL_LIMIT ? `\n\n[${outline.length - SYMBOL_LIMIT} more]` : ''}`;
}

function symbolsTool(lsp: LspService, search?: Search) {
  return tool(
    async (input: { path?: string; query?: string }, cfg: ToolConfig): Promise<string> => {
      try {
        if (!input.path && !input.query) {
          return 'Give a path (the outline of one file) or a query (symbols by name across the project).';
        }

        const { root: workspace, path, note } = at(cfg, input.path);
        const found = await lsp.symbols(workspace, { ...input, path });
        if (typeof found === 'string') {
          const outline = path && search ? await astOutline(search, workspace, path) : null;

          return outline ? formatOutline(outline, input.path) : found;
        }

        if (!found.length) {
          return input.path ? `No symbols found in ${input.path}.` : `No symbols match "${input.query}".`;
        }

        const rows = found
          .slice(0, SYMBOL_LIMIT)
          .map((symbol) =>
            input.path
              ? `${symbol.line}\t${symbol.kind}\t${symbol.name}`
              : `${symbol.path}:${symbol.line}\t${symbol.kind}\t${symbol.container ? `${symbol.container}.` : ''}${symbol.name}`
          );

        return `${note}${rows.join('\n')}${found.length > SYMBOL_LIMIT ? `\n\n[${found.length - SYMBOL_LIMIT} more: narrow the query]` : ''}`;
      } catch (e) {
        return errorText(e);
      }
    },
    {
      name: 'lsp_symbols',
      description:
        'List symbols in a file or project. With path: the outline of that file (functions, classes, methods, types with line numbers) using a language server for TypeScript/JavaScript/Python and an AST outline for other languages (Java, Go, Rust, Kotlin, C/C++, C#, Ruby, Swift, PHP). With query: symbols matching a name across the project via a language server. Cheaper and more exact than reading whole files to find where something is declared.',
      schema: z.object({
        path: z.string().optional().describe('A file, relative to the workspace, to outline.'),
        query: z.string().optional().describe('A name or part of one, to look for across the project.')
      })
    }
  );
}

function definitionTool(lsp: LspService) {
  return tool(
    async (input: { symbol: string; path?: string; line?: number }, cfg: ToolConfig): Promise<string> => {
      try {
        const { root: workspace, path, note } = at(cfg, input.path);
        const places = await lsp.locate(workspace, 'definition', { ...input, path });
        if (typeof places === 'string') {
          return places;
        }

        return places.length ? note + places.map(show).join('\n') : `No definition found for "${input.symbol}".`;
      } catch (e) {
        return errorText(e);
      }
    },
    {
      name: 'lsp_definition',
      description:
        'Go to where a symbol is defined, using a language server. Give the symbol name and the file (and line) where it is used, and it returns the file and line of its definition. Without a file it looks the name up across the project. Follows imports, re-exports and types, which text search cannot.',
      schema: z.object({
        symbol: z.string().min(1).describe('The exact name, such as "greet" or "Greeter".'),
        path: z.string().optional().describe('A file where the symbol appears, relative to the workspace.'),
        line: z.number().int().min(1).optional().describe('The line in that file where the symbol appears (1-based), when it appears more than once.')
      })
    }
  );
}

function referencesTool(lsp: LspService) {
  return tool(
    async (input: { symbol: string; path?: string; line?: number }, cfg: ToolConfig): Promise<string> => {
      try {
        const { root: workspace, path, note } = at(cfg, input.path);
        const places = await lsp.locate(workspace, 'references', { ...input, path });
        if (typeof places === 'string') {
          return places;
        }

        if (!places.length) {
          return `No references found for "${input.symbol}".`;
        }

        const files = new Set(places.map((place) => place.path)).size;

        return `${note}${places.slice(0, REF_LIMIT).map(show).join('\n')}\n\n[${places.length} reference${places.length === 1 ? '' : 's'} in ${files} file${files === 1 ? '' : 's'}${places.length > REF_LIMIT ? `, first ${REF_LIMIT} shown` : ''}]`;
      } catch (e) {
        return errorText(e);
      }
    },
    {
      name: 'lsp_references',
      description:
        "Find every use of a symbol (calls, imports, type uses) with a language server, so you can see what a change would affect. Give the symbol name and the file (and line) where it is declared or used. Unlike text search it ignores other things with the same name, and it finds uses behind aliases and re-exports. Check this before renaming or changing a function's signature.",
      schema: z.object({
        symbol: z.string().min(1).describe('The exact name.'),
        path: z.string().optional().describe('A file where the symbol is declared or used, relative to the workspace.'),
        line: z.number().int().min(1).optional().describe('The line in that file (1-based), when the name appears more than once.')
      })
    }
  );
}

/** Code navigation from language servers (TypeScript, JavaScript, Python), with an ast-grep file outline fallback for other languages. Read-only. */
export function lspTools(lsp: LspService, search?: Search) {
  return [symbolsTool(lsp, search), definitionTool(lsp), referencesTool(lsp)];
}
