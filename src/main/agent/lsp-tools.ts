import { tool } from 'langchain'
import { z } from 'zod'
import type { LspService, Place } from '../lsp/service'
import type { SearchService } from '../search'
import { inWorkspace, relativeTo } from './workspace-path'

const errorText = (e: unknown) => `Error: ${e instanceof Error ? e.message : String(e)}`
const SYMBOL_LIMIT = 80
const REF_LIMIT = 100

const root = (cfg: any): string => {
  const w = cfg?.configurable?.workspace
  if (!w) throw new Error('This chat has no working folder.')
  return w
}

const show = (p: Place) => `${p.path}:${p.line}${p.text ? `  ${p.text}` : ''}`

/** Code navigation from language servers (TypeScript, JavaScript, Python), with an ast-grep file outline fallback for other languages. Read-only. */
export function lspTools(lsp: LspService, search?: SearchService) {
  return [
    tool(
      async (input: { path?: string; query?: string }, cfg: any): Promise<string> => {
        try {
          if (!input.path && !input.query) return 'Give a path (the outline of one file) or a query (symbols by name across the project).'
          const workspace = root(cfg)
          const r = await lsp.symbols(workspace, input)
          if (typeof r === 'string') {
            if (input.path && search) {
              const ast = await search.astGrep()
              const rel = relativeTo(workspace, inWorkspace(workspace, input.path))
              const outline = ast ? await ast.outline(workspace, rel) : null
              if (outline) {
                if (!outline.length) return `No symbols found in ${input.path}.`
                const rows = outline.slice(0, SYMBOL_LIMIT).map((p) => `${p.line}\t${p.kind}\t${p.name}`)
                return `${rows.join('\n')}${outline.length > SYMBOL_LIMIT ? `\n\n[${outline.length - SYMBOL_LIMIT} more]` : ''}`
              }
            }
            return r
          }
          if (!r.length) return input.path ? `No symbols found in ${input.path}.` : `No symbols match "${input.query}".`
          const rows = r.slice(0, SYMBOL_LIMIT).map((p) => (input.path ? `${p.line}\t${p.kind}\t${p.name}` : `${p.path}:${p.line}\t${p.kind}\t${p.container ? `${p.container}.` : ''}${p.name}`))
          return `${rows.join('\n')}${r.length > SYMBOL_LIMIT ? `\n\n[${r.length - SYMBOL_LIMIT} more: narrow the query]` : ''}`
        } catch (e) {
          return errorText(e)
        }
      },
      {
        name: 'symbols',
        description:
          'List symbols in a file or project. With path: the outline of that file (functions, classes, methods, types with line numbers) using a language server for TypeScript/JavaScript/Python and an AST outline for other languages (Java, Go, Rust, Kotlin, C/C++, C#, Ruby, Swift, PHP). With query: symbols matching a name across the project via a language server. Cheaper and more exact than reading whole files to find where something is declared.',
        schema: z.object({
          path: z.string().optional().describe('A file, relative to the workspace, to outline.'),
          query: z.string().optional().describe('A name or part of one, to look for across the project.')
        })
      }
    ),
    tool(
      async (input: { symbol: string; path?: string; line?: number }, cfg: any): Promise<string> => {
        try {
          const r = await lsp.locate(root(cfg), 'definition', input)
          if (typeof r === 'string') return r
          return r.length ? r.map(show).join('\n') : `No definition found for "${input.symbol}".`
        } catch (e) {
          return errorText(e)
        }
      },
      {
        name: 'definition',
        description:
          'Go to where a symbol is defined, using a language server. Give the symbol name and the file (and line) where it is used, and it returns the file and line of its definition. Without a file it looks the name up across the project. Follows imports, re-exports and types, which text search cannot.',
        schema: z.object({
          symbol: z.string().min(1).describe('The exact name, such as "greet" or "Greeter".'),
          path: z.string().optional().describe('A file where the symbol appears, relative to the workspace.'),
          line: z.number().int().min(1).optional().describe('The line in that file where the symbol appears (1-based), when it appears more than once.')
        })
      }
    ),
    tool(
      async (input: { symbol: string; path?: string; line?: number }, cfg: any): Promise<string> => {
        try {
          const r = await lsp.locate(root(cfg), 'references', input)
          if (typeof r === 'string') return r
          if (!r.length) return `No references found for "${input.symbol}".`
          const files = new Set(r.map((p) => p.path)).size
          return `${r.slice(0, REF_LIMIT).map(show).join('\n')}\n\n[${r.length} reference${r.length === 1 ? '' : 's'} in ${files} file${files === 1 ? '' : 's'}${r.length > REF_LIMIT ? `, first ${REF_LIMIT} shown` : ''}]`
        } catch (e) {
          return errorText(e)
        }
      },
      {
        name: 'references',
        description:
          'Find every use of a symbol (calls, imports, type uses) with a language server, so you can see what a change would affect. Give the symbol name and the file (and line) where it is declared or used. Unlike text search it ignores other things with the same name, and it finds uses behind aliases and re-exports. Check this before renaming or changing a function\'s signature.',
        schema: z.object({
          symbol: z.string().min(1).describe('The exact name.'),
          path: z.string().optional().describe('A file where the symbol is declared or used, relative to the workspace.'),
          line: z.number().int().min(1).optional().describe('The line in that file (1-based), when the name appears more than once.')
        })
      }
    )
  ]
}
