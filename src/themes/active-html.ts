/** Puts the theme's title, tab icon and loading screen into index.html, so they are there before any script or stylesheet of the app. For the build config. */
import { readFileSync } from 'node:fs';
import { theme } from './active';

const read = (name: string) => readFileSync(new URL(`./pengy-default/${name}`, import.meta.url), 'utf8');

export function withTheme(html: string): string {
  const favicon = `data:image/svg+xml,${encodeURIComponent(read('assets/favicon.svg'))}`;

  return html
    .replace('<!-- theme:favicon -->', () => `<link rel="icon" type="image/svg+xml" href="${favicon}" />`)
    .replace('<!-- theme:title -->', () => `<title>${theme.brand.appName}</title>`)
    .replace('<!-- splash:style -->', () => `<style>\n${read('visuals/splash.css')}    </style>`)
    .replace('<!-- splash -->', () => read('visuals/splash.html').trim());
}
