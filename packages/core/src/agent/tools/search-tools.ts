import { tool } from 'langchain';
import { z } from 'zod';
import { localContext, type WorkspaceContext, type WorkspaceSearch } from '../../workspace';
import { foldersOf, rootFor } from '../roots';
import type { ToolConfig } from './tool-helpers';
import { formatOutline, OUTLINE_PATTERN } from './outline';

const errorText = (e: unknown) => `Error: ${e instanceof Error ? e.message : String(e)}`;

// One folder per search: the main one, or the added folder that `path` points into.
const scope = async (
  context: WorkspaceContext,
  cfg: ToolConfig,
  path?: string
): Promise<{ workspace: string; path: string | undefined; note: string; added: boolean }> => {
  const main = cfg?.configurable?.workspace;
  if (!main) {
    throw new Error('This chat has no working folder.');
  }

  const at = rootFor(main, foldersOf(cfg), path);
  const rel = at.path ? await context.relativePath(at.root, at.path) : undefined;

  return {
    workspace: at.root,
    path: rel === '.' ? undefined : rel,
    note: at.added ? `[Paths below are relative to ${at.root}; use them with that folder in front.]\n` : '',
    added: at.added
  };
};

function textSearchTool(search: WorkspaceSearch, context: WorkspaceContext) {
  return tool(
    async (
      input: { pattern: string; path?: string; glob?: string; ignore_case?: boolean; fixed?: boolean; context?: number; limit?: number },
      cfg: ToolConfig
    ): Promise<string> => {
      try {
        const { workspace, path, note } = await scope(context, cfg, input.path);
        const found = await search.text(workspace, {
          pattern: input.pattern,
          path,
          glob: input.glob,
          ignoreCase: input.ignore_case,
          fixed: input.fixed,
          context: input.context,
          limit: input.limit
        });
        if (!found.matches) {
          return `No matches for ${JSON.stringify(input.pattern)}${path ? ` in ${path}` : ''}.`;
        }

        return `${note}${found.text}\n\n[${found.matches} match${found.matches === 1 ? '' : 'es'}${found.truncated ? ', output truncated: narrow the pattern, path or glob' : ''}]`;
      } catch (e) {
        return errorText(e);
      }
    },
    {
      name: 'search',
      description:
        'Search file contents in the workspace with a regular expression (ripgrep syntax). It skips .git, node_modules and anything in .gitignore. Returns path:line:text. Use glob to limit files (e.g. "*.ts"), path to limit a folder, context for surrounding lines, fixed for plain text. Prefer this to grep.',
      schema: z.object({
        pattern: z.string().min(1).describe('Regular expression, or plain text with fixed: true.'),
        path: z.string().optional().describe('Folder or file to search, relative to the workspace.'),
        glob: z.string().optional().describe('Only files matching this glob, e.g. "*.tsx" or "src/**/*.ts".'),
        ignore_case: z.boolean().optional(),
        fixed: z.boolean().optional().describe('Match the pattern as literal text.'),
        context: z.number().int().min(0).max(10).optional().describe('Lines of context around each match.'),
        limit: z.number().int().min(1).max(1000).optional().describe('Most matching lines to return (default 200).')
      })
    }
  );
}

function findFilesTool(search: WorkspaceSearch, context: WorkspaceContext) {
  return tool(
    async (input: { glob?: string; pattern?: string; path?: string; limit?: number }, cfg: ToolConfig): Promise<string> => {
      try {
        const { workspace, path, added } = await scope(context, cfg, input.path);
        const listing = await search.files(workspace, { glob: input.glob ?? input.pattern, path, limit: input.limit });
        if (!listing.files.length) {
          return 'No files found.';
        }

        return `${listing.files.map((file) => (added ? `${workspace}/${file}` : file)).join('\n')}${listing.truncated ? `\n\n[Listing truncated at ${listing.files.length} files: narrow the glob or path]` : ''}`;
      } catch (e) {
        return errorText(e);
      }
    },
    {
      name: 'find_files',
      description:
        'List files in the workspace by glob (e.g. "**/*.test.ts" or "package.json"), skipping .git, node_modules and anything in .gitignore. Paths are relative to the workspace.',
      schema: z.object({
        glob: z.string().optional().describe('Glob to match file paths. Omit to list everything (capped).'),
        pattern: z.string().optional().describe('The same as glob; use glob.'),
        path: z.string().optional().describe('Folder to list, relative to the workspace.'),
        limit: z.number().int().min(1).max(500).optional()
      })
    }
  );
}

function astSearchTool(search: WorkspaceSearch, context: WorkspaceContext) {
  return tool(
    async (
      input: { pattern: string; lang?: string; path?: string; glob?: string; limit?: number },
      cfg: { configurable?: { workspace?: string } }
    ): Promise<string> => {
      try {
        const { workspace, path, note } = await scope(context, cfg, input.path);
        const found = await search.ast(workspace, { pattern: input.pattern, lang: input.lang, path, glob: input.glob, limit: input.limit });
        if (!found) {
          return 'Error: ast-grep is not available on this machine. Use search instead.';
        }

        if (!found.matches) {
          return `No AST matches for ${JSON.stringify(input.pattern)}${path ? ` in ${path}` : ''}.${found.warning ? ` (${found.warning})` : ''}`;
        }

        return `${note}${found.text}\n\n[${found.matches} match${found.matches === 1 ? '' : 'es'}${found.truncated ? ', output truncated: narrow the pattern, path or glob' : ''}]${found.warning ? `\n[${found.warning}]` : ''}`;
      } catch (e) {
        return errorText(e);
      }
    },
    {
      name: 'ast_search',
      description:
        'Search code structurally by AST pattern using ast-grep across 20+ languages (TypeScript, JavaScript, Python, Java, Go, Rust, Kotlin, C/C++, etc.). Ignores comments, formatting and whitespace; skips .git, node_modules and .gitignore. Use $VAR to match a single AST node and $$$ARGS to match zero or more nodes (e.g. "fetch($URL, $$$OPTS)" or "export function $NAME($$$) { $$$ }"). Prefer this over search when matching code structure or multi-line syntax, and over symbols/references for languages without a language server.',
      schema: z.object({
        pattern: z.string().min(1).describe('ast-grep code pattern, e.g. "console.log($$$ARGS)" or "class $NAME extends $BASE { $$$ }".'),
        lang: z
          .string()
          .optional()
          .describe('Language name (e.g. "ts", "tsx", "js", "py", "java", "go", "rs"). Optional: inferred from file extensions when omitted.'),
        path: z.string().optional().describe('Folder or file to search, relative to the workspace.'),
        glob: z.string().optional().describe('Only files matching this glob, e.g. "*.ts" or "src/**/*.tsx".'),
        limit: z.number().int().min(1).max(500).optional().describe('Most matches to return (default 100).')
      })
    }
  );
}

const OUTLINE_LIMIT = 400;

function codeOutlineTool(search: WorkspaceSearch, context: WorkspaceContext) {
  return tool(
    async (input: { path?: string; glob?: string; limit?: number }, config: ToolConfig): Promise<string> => {
      try {
        const { workspace, path, note } = await scope(context, config, input.path);
        const found = await search.text(workspace, { pattern: OUTLINE_PATTERN, path, glob: input.glob, limit: input.limit ?? OUTLINE_LIMIT });
        const outline = formatOutline(found.text);
        if (!outline.declarations) {
          return `No declarations found${path ? ` in ${path}` : ''}.`;
        }

        return `${note}${outline.text}\n\n[${outline.declarations} declaration${outline.declarations === 1 ? '' : 's'}${found.truncated ? ', output truncated: narrow the path or glob' : ''}]`;
      } catch (e) {
        return errorText(e);
      }
    },
    {
      name: 'code_outline',
      description:
        'Outline code without reading it: the classes, functions, methods and types declared in a file or folder, each with its line number, grouped by file. Skips .git, node_modules and anything in .gitignore. Use it to see how a folder or a big file is laid out and pick what to read, then read_file just that range. Found by pattern, not parsed, so an unusual declaration can be missing.',
      schema: z.object({
        path: z.string().optional().describe('Folder or file to outline, relative to the workspace. Omit for the whole project (capped).'),
        glob: z.string().optional().describe('Only files matching this glob, e.g. "*.ts" or "src/**/*.py".'),
        limit: z.number().int().min(1).max(1000).optional().describe(`Most declarations to return (default ${OUTLINE_LIMIT}).`)
      })
    }
  );
}

/** Search the workspace for code: text by regular expression, and files by name. Read-only; paths are confined to the workspace. */
export function searchTools(search: WorkspaceSearch, context: WorkspaceContext = localContext) {
  return [textSearchTool(search, context), findFilesTool(search, context), astSearchTool(search, context), codeOutlineTool(search, context)];
}
