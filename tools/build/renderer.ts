/** The Vite settings of the web renderer (apps/web), shared by the desktop window build and the standalone web build. */
import { resolve } from 'node:path';
import { transformAsync } from '@babel/core';
import signalsTransform from '@preact/signals-react-transform';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin, PluginOption } from 'vite';
import { withTheme } from '../../packages/themes/src/active-html';
import { readPathAliases, repositoryRoot } from './aliases';

export const webRoot = resolve(repositoryRoot, 'apps/web');

/** Automatically instruments React components with `@preact/signals-react` tracking so signal reads through helpers (e.g. `stateOf()`) subscribe cleanly. */
function preactSignalsReact(): Plugin {
  return {
    name: 'pengy:signals-react',
    enforce: 'pre',
    async transform(code, id) {
      if (!id.endsWith('.tsx') || id.includes('node_modules')) {
        return null;
      }

      const result = await transformAsync(code, {
        filename: id,
        babelrc: false,
        configFile: false,
        sourceMaps: true,
        parserOpts: { plugins: ['typescript', 'jsx'] },
        plugins: [[signalsTransform, { mode: 'all' }]]
      });

      return result?.code ? { code: result.code, map: result.map ?? null } : null;
    }
  };
}

export function rendererPlugins(): PluginOption[] {
  const themeHtml: Plugin = { name: 'pengy:theme-html', transformIndexHtml: withTheme };

  return [preactSignalsReact(), react(), tailwindcss(), themeHtml];
}

export const rendererAliases = readPathAliases;
