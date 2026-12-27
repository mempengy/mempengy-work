/** What the Node-side builds (the desktop main process, the CLI and the headless server) bundle and what they leave in node_modules. */
import type { Plugin } from 'vite';

/**
 * Packages built into the main process's own files. Reading the agent stack as hundreds of separate files was most of the start-up
 * time. Everything else in `dependencies` stays in node_modules: native modules, packages that find their own WASM or binaries next
 * to themselves (@betteroffice/*, codegraph, ripgrep...), and ones loaded on first use.
 */
export const BUNDLED_IN_MAIN = [
  '@dagrejs/dagre',
  '@langchain/anthropic',
  '@langchain/core',
  '@langchain/google-genai',
  '@langchain/langgraph',
  '@langchain/mcp-adapters',
  '@langchain/ollama',
  '@langchain/openai',
  '@modelcontextprotocol/client',
  'deepagents',
  'jsonrepair',
  'jszip',
  'langchain',
  'pptxgenjs',
  'remark-gfm',
  'remark-parse',
  'unified'
];

/** The LangChain model packages this app installs; each is loaded when a model of that provider is first used. */
const MODEL_PACKAGES = BUNDLED_IN_MAIN.filter((packageName) => /^@langchain\/(anthropic|google-genai|ollama|openai)$/.test(packageName));

/**
 * LangChain imports a provider's package by a name it computes, which a bundler cannot follow: the package would come from
 * node_modules with a second copy of @langchain/core. This spells the names out. The build fails if LangChain changes that line.
 */
export function bundledModelPackages(): Plugin {
  const computed = 'await import(config.package)';
  const cases = MODEL_PACKAGES.map((packageName) => `config.package === '${packageName}' ? await import('${packageName}') : `).join('');

  return {
    name: 'pengy:bundled-model-packages',
    transform(code, id) {
      if (!/\/langchain\/dist\/chat_models\/universal\.js$/.test(id.replaceAll('\\', '/').split('?')[0])) {
        return;
      }

      if (!code.includes(computed)) {
        this.error(`langchain no longer contains "${computed}": update bundledModelPackages in tools/build/bundling.ts`);
      }

      return { code: code.replace(computed, () => `(${cases}${computed})`), map: null };
    }
  };
}
