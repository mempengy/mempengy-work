import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (p: string) => readFileSync(new URL(`../../src/renderer/${p}`, import.meta.url), 'utf8')

// The splash cannot import anything, so it repeats the logo and the theme's colours.
test('the splash draws the same penguin as the logo', () => {
  const paths = [...read('src/components/MempengyMark.tsx').matchAll(/^ {2}(?:body|wing|ground|beak): '([^']+)'/gm)].map((m) => m[1])
  assert.equal(paths.length, 4)
  const html = read('index.html')
  for (const d of paths) assert.ok(html.includes(`d="${d}"`), d)
})

test('the splash wears the colours of the theme', () => {
  const css = read('../themes/pengy-default/tokens.css')
  const html = read('index.html')
  const numbers = (s: string) => s.replace(/\d+\.\d+/g, (n) => String(Number(n)))
  for (const block of [css.slice(css.indexOf(':root {')), css.slice(css.indexOf('\n.dark {'))]) {
    for (const name of ['background', 'foreground', 'primary', 'muted-foreground']) {
      const value = block.match(new RegExp(`--${name}: ([^;]+);`))![1]
      assert.ok(numbers(html).includes(numbers(value)), `${name}: ${value}`)
    }
  }
})
