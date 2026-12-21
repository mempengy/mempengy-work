import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { migrateDatabase } from '../../src/main/migrations'
import { ArtifactStore } from '../../src/main/artifacts'
import { officeTools } from '../../src/main/agent/office-tools'
import { blankOffice, stripAnchors, textOf } from '../../src/main/agent/office'

function setup(workspace = '') {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  migrateDatabase(db)
  for (const id of ['t1', 't2']) db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES (?, 'T', 'm', 1, 1)").run(id)
  const store = new ArtifactStore(db)
  const tools = Object.fromEntries(officeTools(store).map((t) => [t.name, t]))
  /** Calls a tool as the agent would, in chat `thread`. */
  const call = async (name: string, args: Record<string, unknown>, thread = 't1') => String(await (tools[name] as unknown as { invoke: (a: unknown, c: unknown) => Promise<unknown> }).invoke(args, { configurable: { thread_id: thread, workspace } }))
  /** The raw result, which is a list of parts when it carries a picture. */
  const raw = async (name: string, args: Record<string, unknown>, model?: string) =>
    (await (tools[name] as unknown as { invoke: (a: unknown, c: unknown) => Promise<{ content: unknown }> }).invoke(
      { id: 'c1', name, args, type: 'tool_call' },
      { configurable: { thread_id: 't1', workspace, model } }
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
  await assert.rejects(call('office_create', { format: 'docx', title: 'Empty' }), /did not match expected schema/) // Word files are not an office kind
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

test('pptx_edit adds a picture from the workspace, and only from there', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'office-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ws = join(dir, 'ws')
  mkdirSync(ws)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  writeFileSync(join(ws, 'dot.png'), png)
  writeFileSync(join(dir, 'secret.png'), png)
  const { store, call } = setup(ws)
  await call('office_create', deck)
  const add = (path: string) => call('pptx_edit', { edits: [{ op: 'add_image_file', slide: 2, name: 'Dot', rect: { x: 10, y: 10, width: 50, height: 50 }, path }] })
  assert.match(await add('dot.png'), /Updated #1 .* to version 2/)
  assert.match(await call('office_read', { slide: 2 }), /"Dot"/)
  assert.match(await add('../secret.png'), /^Error: That path is outside the folder/)
  assert.match(await add('missing.png'), /^Error: Edit 1: no picture at missing.png/)
  assert.equal(store.get('t1', 1)!.version, 2, 'a refused edit stores nothing')
})

test('several files need an id, and a chat only sees its own', async () => {
  const { call } = setup()
  assert.match(await call('office_outline', {}), /^Error: There is no Office file/)
  await call('office_create', deck)
  await call('office_create', { format: 'xlsx', title: 'Notes', sheets: [{ name: 'A', rows: [['x']] }] })
  assert.match(await call('office_outline', {}), /several Office files, so pass artifact_id: #1 "Q3 review" \(pptx\), #2 "Notes" \(xlsx\)/)
  assert.equal(JSON.parse(await call('office_outline', { artifact_id: 2 })).format, 'xlsx')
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

test('office_preview refuses Excel, which has no page view', async () => {
  const { call, raw } = setup()
  await call('office_create', { format: 'xlsx', title: 'Sheet', sheets: [{ name: 'A', rows: [['x'], [1]] }] })
  assert.match((await raw('office_preview', { artifact_id: 1 }, 'anthropic:x')) as string, /no page view/)
})

test('a blank file the user starts is one the agent can read and fill in, and names never collide', async () => {
  const { store, call } = setup()
  const start = async (format: 'xlsx' | 'pptx', base: string) => {
    const bytes = await blankOffice(format)
    return store.createOffice('t1', store.freeTitle('t1', base, 'office', format), format, bytes, await textOf(bytes, format))
  }
  const a = await start('xlsx', 'Untitled spreadsheet')
  const b = await start('xlsx', 'Untitled spreadsheet')
  assert.deepEqual([a.title, b.title], ['Untitled spreadsheet', 'Untitled spreadsheet 2'])
  assert.equal(store.list('t1').length, 2) // the second did not replace the first
  // with two files the agent must say which; with its id it fills in the user's blank sheet
  assert.match(await call('xlsx_write', { cells: [{ cell: 'A1', value: 'x' }] }), /several Office files/)
  assert.match(await call('xlsx_write', { artifact_id: a.id, cells: [{ cell: 'A1', value: 'Region' }, { cell: 'B1', value: 'Sales' }, { cell: 'B2', value: 5 }] }), /Updated #1/)
  assert.match(store.get('t1', a.id)!.markdown, /Region/)
  // a blank deck opens, and is empty rather than carrying placeholder words
  const d = await start('pptx', 'Untitled presentation')
  assert.doesNotMatch(d.markdown, /Click to add/i)
  assert.match(await call('office_outline', { artifact_id: d.id }), /slide/i)
  assert.equal(store.freeTitle('t1', 'Untitled document', 'doc'), 'Untitled document') // a Markdown document is a different kind
})
