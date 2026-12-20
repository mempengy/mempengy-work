import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintDeck } from '../../src/main/agent/deck-lint'
import { applyEdits, loadDeck, saveDeck, sidecarOf, type DeckDoc } from '../../src/main/agent/deck-store'

const doc = (): DeckDoc => ({
  title: 'T',
  slides: [
    { layout: 'title', title: 'Hello' },
    { layout: 'bullets', title: 'One', bullets: ['a', 'b'] },
    { layout: 'bullets', title: 'Two', bullets: ['c'] }
  ]
})

test('applyEdits updates, inserts, moves and deletes in order', () => {
  const d = applyEdits(doc(), [
    { op: 'update', slide: 2, set: { title: 'Revenue grew 18%' } },
    { op: 'insert', at: 2, slide: { layout: 'section', title: 'Part' } },
    { op: 'move', from: 4, to: 1 },
    { op: 'delete', slide: 2 }
  ])
  assert.deepEqual(d.slides.map((s) => s.title), ['Two', 'Part', 'Revenue grew 18%'])
  assert.equal(d.slides[2].bullets?.[0], 'a')
})

test('applyEdits does not change its input and rejects bad slide numbers', () => {
  const d = doc()
  applyEdits(d, [{ op: 'update', slide: 1, set: { title: 'X' } }])
  assert.equal(d.slides[0].title, 'Hello')
  assert.throws(() => applyEdits(d, [{ op: 'delete', slide: 9 }]), /no slide 9/)
  assert.throws(() => applyEdits(d, [{ op: 'delete', slide: 1 }, { op: 'delete', slide: 1 }, { op: 'delete', slide: 1 }]), /at least one slide/)
})

test('lintDeck flags crowded, long and repeated slides', () => {
  const w = lintDeck([
    { layout: 'title', title: 'Deck' },
    { layout: 'bullets', title: 'A '.repeat(60), bullets: ['1', '2', '3', '4', '5', '6'] },
    { layout: 'bullets', title: 'A '.repeat(60), bullets: [Array(20).fill('word').join(' ')] },
    { layout: 'bullets', title: 'Four', bullets: ['x'] },
    { layout: 'table', title: 'T', rows: [['a', 'b'], ['c']] }
  ])
  const all = w.join('\n')
  assert.match(all, /Slide 2.*wrap to 3/)
  assert.match(all, /Slide 2.*6 lines in bullets/)
  assert.match(all, /Slide 3.*over 18 words/)
  assert.match(all, /Slide 3.*same title as slide 2/)
  assert.match(all, /different numbers of cells/)
  assert.match(all, /three bullet slides in a row/)
  assert.match(all, /closing slide/)
})

test('lintDeck is quiet for a tidy deck', () => {
  assert.deepEqual(lintDeck([{ layout: 'title', title: 'Hi' }, { layout: 'bullets', title: 'Point', bullets: ['a', 'b'], notes: 'n' }]), [])
})

test('saveDeck writes the pptx and an editable source that loads back', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'deck-'))
  const p = join(dir, 'q3.pptx')
  await saveDeck(p, doc(), (x) => x)
  assert.ok(existsSync(p) && existsSync(sidecarOf(p)))
  assert.equal(readFileSync(p).subarray(0, 2).toString(), 'PK')
  assert.equal(loadDeck(p).slides.length, 3)
  assert.throws(() => loadDeck(join(dir, 'other.pptx')), /no editable source/)
})

test('kpi and chart-with-takeaways slides build; a kpi with one stat is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'deck-'))
  const p = join(dir, 'k.pptx')
  const ok = await saveDeck(p, { slides: [
    { layout: 'kpi', title: 'Q3 in numbers', stats: [{ value: '$4.2M', label: 'Revenue' }, { value: '18%', label: 'Growth' }, { value: '92', label: 'NPS' }] },
    { layout: 'chart', title: 'Revenue by quarter', bullets: ['Q3 was the best quarter'], chart: { type: 'column', labels: ['Q1', 'Q2', 'Q3'], series: [{ name: 'Rev', values: [1, 2, 3] }] } }
  ] }, (x) => x)
  assert.ok(Array.isArray(ok))
  await assert.rejects(saveDeck(p, { slides: [{ layout: 'kpi', title: 'X', stats: [{ value: '1', label: 'a' }] as never }] }, (x) => x), /2 to 4 stats/)
})
