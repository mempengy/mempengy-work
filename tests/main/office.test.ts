import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { migrateDatabase } from '../../src/main/migrations'
import { ArtifactStore } from '../../src/main/artifacts'
import { officeTools } from '../../src/main/agent/office-tools'
import { stripAnchors } from '../../src/main/agent/office'

function setup() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  migrateDatabase(db)
  for (const id of ['t1', 't2']) db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES (?, 'T', 'm', 1, 1)").run(id)
  const store = new ArtifactStore(db)
  const tools = Object.fromEntries(officeTools(store).map((t) => [t.name, t]))
  /** Calls a tool as the agent would, in chat `thread`. */
  const call = async (name: string, args: Record<string, unknown>, thread = 't1') => String(await (tools[name] as unknown as { invoke: (a: unknown, c: unknown) => Promise<unknown> }).invoke(args, { configurable: { thread_id: thread, workspace: '' } }))
  /** The raw result, which is a list of parts when it carries a picture. */
  const raw = async (name: string, args: Record<string, unknown>, model?: string) =>
    (await (tools[name] as unknown as { invoke: (a: unknown, c: unknown) => Promise<{ content: unknown }> }).invoke(
      { id: 'c1', name, args, type: 'tool_call' },
      { configurable: { thread_id: 't1', workspace: '', model } }
    )).content
  return { store, call, raw }
}

const deck = {
  format: 'pptx',
  title: 'Q3 review',
  slides: [
    { layout: 'title', title: 'Q3 Review', subtitle: 'Growth and risks' },
    { layout: 'bullets', title: 'Revenue grew 18% on renewals', bullets: ['Renewals up 22%', 'New logos flat'], notes: 'Say thanks.' },
    { layout: 'closing', title: 'Thank you' }
  ]
}

test('office_create makes a stored pptx with a text rendering, and the same title replaces it', async () => {
  const { store, call } = setup()
  const r = await call('office_create', deck)
  assert.match(r, /Created PPTX file #1 "Q3 review"/)
  assert.match(r, /\[\[office:1\|Q3 review\]\]/)
  const a = store.get('t1', 1)!
  assert.equal(a.kind, 'office')
  assert.equal(a.format, 'pptx')
  assert.match(a.markdown, /Revenue grew 18% on renewals/)
  assert.doesNotMatch(a.markdown, /pptx-export/)
  assert.equal(Buffer.from(store.getBytes('t1', 1)!.subarray(0, 2)).toString(), 'PK')
  assert.match(await call('office_create', deck), /Replaced PPTX file #1 .*\(version 2\)/)
  assert.equal(store.list('t1').length, 1)
})

test('office_create reports layout problems and refuses missing content', async () => {
  const { call } = setup()
  assert.match(await call('office_create', { ...deck, slides: [{ layout: 'bullets', bullets: ['a'] }, { layout: 'bullets', title: 'x', bullets: ['a'] }] }), /Layout problems to fix/)
  assert.match(await call('office_create', { format: 'docx', title: 'Empty' }), /^Error: A Word file needs markdown/)
  await assert.rejects(call('office_create', { format: 'pptx', title: 'Nope', slides: deck.slides, theme: 'neon' }), /did not match expected schema/)
})

test('office_outline, office_read and office_find see the deck', async () => {
  const { call } = setup()
  await call('office_create', deck)
  const outline = JSON.parse(await call('office_outline', {}))
  assert.equal(outline.slides, 3)
  assert.deepEqual(outline.outline.slides.map((s: { title: string }) => s.title), ['Q3 Review', 'Revenue grew 18% on renewals', 'Thank you'])
  const slide = JSON.parse(await call('office_read', { slide: 2 }))
  assert.equal(slide.title, 'Revenue grew 18% on renewals')
  const found = JSON.parse(await call('office_find', { query: 'Renewals up' }))
  assert.equal(found.matches[0].slide, 2)
  assert.match(await call('office_read', { slide: 9 }), /^Error: There is no slide 9/)
})

test('office_replace changes the wording, keeps one new version, and refuses unclear or missing text', async () => {
  const { store, call } = setup()
  await call('office_create', deck)
  const r = await call('office_replace', { edits: [{ find: 'grew 18%', replace: 'grew 21%' }] })
  assert.match(r, /Updated #1 .* to version 2/)
  assert.match(store.get('t1', 1)!.markdown, /Revenue grew 21% on renewals/)
  assert.equal(store.versions('t1', 1).length, 1)
  assert.match(await call('office_replace', { edits: [{ find: 'New logos flat', replace: 'X' }, { find: 'nothing like this', replace: 'Y' }] }), /^Error: "nothing like this" was not found/)
  assert.equal(store.get('t1', 1)!.version, 2, 'a refused batch stores nothing')
  assert.match(await call('office_replace', { edits: [{ find: 'e', replace: 'E' }] }), /occurs \d+ times/)
})

test('pptx_edit takes slide numbers as the user sees them', async () => {
  const { store, call } = setup()
  await call('office_create', deck)
  assert.match(await call('pptx_edit', { edits: [{ op: 'set_notes', slide: 2, text: 'Mention APAC.' }] }), /Updated #1/)
  assert.match(JSON.stringify(JSON.parse(await call('office_read', { slide: 2 }))), /Mention APAC/)
  await call('pptx_edit', { edits: [{ op: 'delete_slide', slide: 3 }] })
  assert.equal(JSON.parse(await call('office_outline', {})).slides, 2)
  assert.doesNotMatch(store.get('t1', 1)!.markdown, /Thank you/)
  const bad = await call('pptx_edit', { edits: [{ op: 'no_such_op' }] })
  assert.match(bad, /^Error/)
  assert.equal(store.get('t1', 1)!.version, 3, 'a refused edit stores nothing')
})

test('Word files: create, find, replace', async () => {
  const { store, call } = setup()
  await call('office_create', { format: 'docx', title: 'Summary', markdown: '# Summary\n\nRevenue grew **18%** on strong renewals.\n\nChurn is 2.1%.' })
  assert.equal(store.get('t1', 1)!.format, 'docx')
  assert.match(JSON.stringify(JSON.parse(await call('office_find', { query: 'Churn is' }))), /p\d+/)
  await call('office_replace', { edits: [{ find: 'Churn is 2.1%', replace: 'Churn is 1.9%' }] })
  assert.match(store.get('t1', 1)!.markdown, /Churn is 1\.9%/)
  assert.match(await call('office_replace', { edits: [{ find: 'zzz', replace: 'y' }] }), /^Error: "zzz" was not found/)
})

test('Excel files: create, read cells, write values and formulas', async () => {
  const { store, call } = setup()
  await call('office_create', { format: 'xlsx', title: 'Sales', sheets: [{ name: 'Sales', rows: [['Region', 'Revenue'], ['EMEA', 4.2], ['APAC', 3.1], ['Total', '=SUM(B2:B3)']] }] })
  assert.match(store.get('t1', 1)!.markdown, /7\.3/)
  const cells = JSON.parse(await call('office_read', { range: 'A1:B4' }))
  assert.equal(cells.cells.length, 8)
  await call('xlsx_write', { sheet: 'Sales', cells: [{ cell: 'B2', value: 5 }, { cell: 'A5', value: 'LATAM' }, { cell: 'B5', formula: 'B2*2' }] })
  const md = store.get('t1', 1)!.markdown
  assert.match(md, /LATAM/)
  assert.match(md, /\b10\b/, 'the new formula is calculated')
  assert.match(md, /8\.1/, 'the total follows the edited cell')
  assert.match(await call('pptx_edit', { edits: [{ op: 'set_notes', slide: 1, text: 'x' }] }), /^Error: pptx_edit works on PowerPoint/)
  assert.match(await call('office_replace', { edits: [{ find: 'a', replace: 'b' }] }), /xlsx_write/)
})

test('several files need an id, and a chat only sees its own', async () => {
  const { call } = setup()
  assert.match(await call('office_outline', {}), /^Error: There is no Office file/)
  await call('office_create', deck)
  await call('office_create', { format: 'docx', title: 'Notes', markdown: '# Notes\n\nHi.' })
  assert.match(await call('office_outline', {}), /several Office files, so pass artifact_id: #1 "Q3 review" \(pptx\), #2 "Notes" \(docx\)/)
  assert.equal(JSON.parse(await call('office_outline', { artifact_id: 2 })).format, 'docx')
  assert.match(await call('office_outline', { artifact_id: 1 }, 't2'), /^Error/)
})

test('stripAnchors removes the engine position markers only', () => {
  assert.equal(stripAnchors('<!-- pptx-export:0 -->\n## Slide 1\n\n<!-- docx-story: body body -->\n\n<!-- xlsx-export:1 -->\ntext **bold**\n'), '## Slide 1\n\ntext **bold**')
})

test('office_preview returns a picture to models that can see one, and text to the rest', async () => {
  const { call, raw } = setup()
  await call('office_create', deck)
  const parts = (await raw('office_preview', { page: 2 }, 'anthropic:claude-sonnet-5-5')) as { type: string; text?: string; image_url?: { url: string } }[]
  assert.equal(parts[0].type, 'text')
  assert.match(parts[0].text!, /Slide 2 of 3/)
  assert.equal(parts[1].type, 'image_url')
  const png = Buffer.from(parts[1].image_url!.url.split(',')[1], 'base64')
  assert.equal(png.subarray(1, 4).toString(), 'PNG')
  assert.ok(png.length > 2000)
  const text = await raw('office_preview', { page: 2 }, 'openai:gpt-5')
  assert.equal(typeof text, 'string')
  assert.match(text as string, /cannot be shown pictures/)
  assert.match((await raw('office_preview', { page: 9 }, 'anthropic:x')) as string, /Error: There is no slide 9; the deck has 3/)
})

test('office_preview shows a Word page and refuses Excel', async () => {
  const { call, raw } = setup()
  await call('office_create', { format: 'docx', title: 'Memo', markdown: '# Memo\n\nHello there.' })
  const parts = (await raw('office_preview', { artifact_id: 1 }, 'google:gemini')) as { type: string; text?: string }[]
  assert.match(parts[0].text!, /Page 1 of 1/)
  assert.equal(parts[1].type, 'image_url')
  await call('office_create', { format: 'xlsx', title: 'Sheet', sheets: [{ name: 'A', rows: [['x'], [1]] }] })
  assert.match((await raw('office_preview', { artifact_id: 2 }, 'anthropic:x')) as string, /no page view/)
})
