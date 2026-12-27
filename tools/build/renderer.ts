/** The Vite settings of the web renderer (apps/web), shared by the desktop window build and the standalone web build. */
import { resolve } from 'node:path';
import preact from '@preact/preset-vite';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin, PluginOption } from 'vite';
import { withTheme } from '../../packages/themes/src/active-html';
import { readPathAliases, repositoryRoot } from './aliases';

export const webRoot = resolve(repositoryRoot, 'apps/web');

export function rendererPlugins(): PluginOption[] {
  const themeHtml: Plugin = { name: 'pengy:theme-html', transformIndexHtml: withTheme };

  return [preact(), tailwindcss(), themeHtml];
}

export const rendererAliases = readPathAliases;
