/** Puts the theme's loading screen into index.html, so it paints before any script or stylesheet of the app. For the build config. */
import { readFileSync } from 'node:fs'

const read = (name: string) => readFileSync(new URL(`./pengy-default/visuals/${name}`, import.meta.url), 'utf8')

export function withSplash(html: string): string {
  return html.replace('<!-- splash:style -->', () => `<style>\n${read('splash.css')}    </style>`).replace('<!-- splash -->', () => read('splash.html').trim())
}
