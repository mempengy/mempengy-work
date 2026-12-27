import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import preact from '@preact/preset-vite';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { withTheme } from '@mempengy/themes/active-html';

/**
 * Packages built into the main process's own files. Reading the agent stack as hundreds of separate files was most of the start-up
 * time. Everything else in `dependencies` stays in node_modules: native modules, packages that find their own WASM or binaries next
 * to themselves (@betteroffice/*, codegraph, ripgrep...), and ones loaded on first use.
 */
const BUNDLED_IN_MAIN = [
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
function bundledModelPackages(): Plugin {
  const computed = 'await import(config.package)';
  const cases = MODEL_PACKAGES.map((packageName) => `config.package === '${packageName}' ? await import('${packageName}') : `).join('');

  return {
    name: 'pengy:bundled-model-packages',
    transform(code, id) {
      if (!/\/langchain\/dist\/chat_models\/universal\.js$/.test(id.replaceAll('\\', '/').split('?')[0])) {
        return;
      }

      if (!code.includes(computed)) {
        this.error(`langchain no longer contains "${computed}": update bundledModelPackages in electron.vite.config.ts`);
      }

      return { code: code.replace(computed, () => `(${cases}${computed})`), map: null };
    }
  };
}

export default defineConfig({
  main: {
    plugins: [bundledModelPackages()],
    build: {
      externalizeDeps: { exclude: BUNDLED_IN_MAIN },
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          cli: resolve('src/cli/index.ts'),
          server: resolve('src/main/server/index.ts')
        }
      }
    }
  },
  // Sandboxed preloads must be CommonJS.
  preload: { build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } } },
  renderer: {
    build: { minify: true },
    resolve: { alias: { '@': resolve('src/renderer/src') } },
    plugins: [preact(), tailwindcss(), { name: 'pengy:theme-html', transformIndexHtml: withTheme }],
    server: { port: 5173, host: '127.0.0.1' }
  }
});
