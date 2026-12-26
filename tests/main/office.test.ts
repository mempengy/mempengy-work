import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence/sqlite-dialect';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import JSZip from 'jszip';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';
import { officeTools } from '../../contrib/office/server/tools';
import { buildDeck, numberFormat } from '../../contrib/office/common/engine/pptx';
import { blankOffice, stripAnchors, textOf } from '../../contrib/office/common/engine/office';

async function setup(workspace = '') {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  for (const id of ['t1', 't2']) {
    db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES (?, 'T', 'm', 1, 1)").run(id);
  }

  const store = new ArtifactStore(wrapSqliteDatabase(db));
  const tools = Object.fromEntries(officeTools(store).map((tool) => [tool.name, tool]));
  /** Calls a tool as the agent would, in chat `thread`. */
  const call = async (name: string, args: Record<string, unknown>, thread = 't1') =>
    String(
      await (tools[name] as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, {
        configurable: { thread_id: thread, workspace }
      })
    );
  /** The raw result, which is a list of parts when it carries a picture. */
  const raw = async (name: string, args: Record<string, unknown>, model?: string) => {
    const reply = await (tools[name] as unknown as { invoke: (input: unknown, config: unknown) => Promise<{ content: unknown }> }).invoke(
      { id: 'c1', name, args, type: 'tool_call' },
      { configurable: { thread_id: 't1', workspace, model } }
    );

    return reply.content;
  };

  return { store, call, raw };
}

const deck = {
  format: 'pptx',
  title: 'Q3 review',
  slides: [
    { layout: 'title', title: 'Q3 Review', subtitle: 'Growth and risks' },
    { layout: 'bullets', title: 'Revenue grew 18% on renewals', bullets: ['Renewals up 22%', 'New logos flat'], notes: 'Say thanks.' },
    { layout: 'closing', title: 'Thank you' }
  ]
};

test('office_create makes a stored pptx with a text rendering, and the same title replaces it only when asked', async () => {
  const { store, call } = await setup();
  const result = await call('office_create', deck);
  assert.match(result, /Created PPTX file #1 "Q3 review"/);
  assert.match(result, /\[\[file:1\|Q3 review\]\]/);
  const artifact = (await store.get('t1', 1))!;
  assert.equal(artifact.kind, 'file');
  assert.equal(artifact.format, 'pptx');
  assert.match(artifact.markdown, /Revenue grew 18% on renewals/);
  assert.doesNotMatch(artifact.markdown, /pptx-export/);
  assert.equal(Buffer.from((await store.getBytes('t1', 1))!.subarray(0, 2)).toString(), 'PK');
  assert.match(await call('office_create', deck), /already exists, so nothing was changed/);
  assert.match(await call('office_create', { ...deck, replace: true }), /Replaced PPTX file #1 .*\(version 2\)/);
  assert.equal((await store.list('t1')).length, 1);
});

test('office_create reports layout problems and refuses missing content', async () => {
  const { call } = await setup();
  assert.match(
    await call('office_create', {
      ...deck,
      slides: [
        { layout: 'bullets', bullets: ['a'] },
        { layout: 'bullets', title: 'x', bullets: ['a'] }
      ]
    }),
    /Layout problems to fix/
  );
  await assert.rejects(call('office_create', { format: 'docx', title: 'Empty' }), /did not match expected schema/); // Word files are not an office kind
  await assert.rejects(call('office_create', { format: 'pptx', title: 'Nope', slides: deck.slides, theme: 'neon' }), /did not match expected schema/);
});

test('office_outline, office_read and office_find see the deck', async () => {
  const { call } = await setup();
  await call('office_create', deck);
  const outline = JSON.parse(await call('office_outline', {}));
  assert.equal(outline.slides, 3);
  assert.deepEqual(
    outline.outline.slides.map((slideEntry: { title: string }) => slideEntry.title),
    ['Q3 Review', 'Revenue grew 18% on renewals', 'Thank you']
  );
  const slide = JSON.parse(await call('office_read', { slide: 2 }));
  assert.equal(slide.title, 'Revenue grew 18% on renewals');
  const found = JSON.parse(await call('office_find', { query: 'Renewals up' }));
  assert.equal(found.matches[0].slide, 2);
  assert.match(await call('office_read', { slide: 9 }), /^Error: There is no slide 9/);
});

test('office_replace changes the wording, keeps one new version, and refuses unclear or missing text', async () => {
  const { store, call } = await setup();
  await call('office_create', deck);
  const result = await call('office_replace', { edits: [{ find: 'grew 18%', replace: 'grew 21%' }] });
  assert.match(result, /Updated #1 .* to version 2/);
  assert.match((await store.get('t1', 1))!.markdown, /Revenue grew 21% on renewals/);
  assert.equal((await store.versions('t1', 1)).length, 1);
  assert.match(
    await call('office_replace', {
      edits: [
        { find: 'New logos flat', replace: 'X' },
        { find: 'nothing like this', replace: 'Y' }
      ]
    }),
    /^Error: "nothing like this" was not found/
  );
  assert.equal((await store.get('t1', 1))!.version, 2, 'a refused batch stores nothing');
  assert.match(await call('office_replace', { edits: [{ find: 'e', replace: 'E' }] }), /occurs \d+ times/);
});

test('office_pptx_edit takes slide numbers as the user sees them', async () => {
  const { store, call } = await setup();
  await call('office_create', deck);
  assert.match(await call('office_pptx_edit', { edits: [{ op: 'set_notes', slide: 2, text: 'Mention APAC.' }] }), /Updated #1/);
  assert.match(JSON.stringify(JSON.parse(await call('office_read', { slide: 2 }))), /Mention APAC/);
  await call('office_pptx_edit', { edits: [{ op: 'delete_slide', slide: 3 }] });
  assert.equal(JSON.parse(await call('office_outline', {})).slides, 2);
  assert.doesNotMatch((await store.get('t1', 1))!.markdown, /Thank you/);
  const bad = await call('office_pptx_edit', { edits: [{ op: 'no_such_op' }] });
  assert.match(bad, /^Error/);
  assert.equal((await store.get('t1', 1))!.version, 3, 'a refused edit stores nothing');
});

test('office_pptx_edit adds a picture from the workspace, and only from there', async (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'office-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const ws = join(dir, 'ws');
  mkdirSync(ws);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  writeFileSync(join(ws, 'dot.png'), png);
  writeFileSync(join(dir, 'secret.png'), png);
  const { store, call } = await setup(ws);
  await call('office_create', deck);
  const add = (path: string) =>
    call('office_pptx_edit', { edits: [{ op: 'add_image_file', slide: 2, name: 'Dot', rect: { x: 10, y: 10, width: 50, height: 50 }, path }] });
  assert.match(await add('dot.png'), /Updated #1 .* to version 2/);
  assert.match(await call('office_read', { slide: 2 }), /"Dot"/);
  assert.match(await add('../secret.png'), /^Error: That path is outside the folder/);
  assert.match(await add('missing.png'), /^Error: Edit 1: no picture at missing.png/);
  assert.equal((await store.get('t1', 1))!.version, 2, 'a refused edit stores nothing');
});

test('several files need an id, and a chat only sees its own', async () => {
  const { call } = await setup();
  assert.match(await call('office_outline', {}), /^Error: There is no Office file/);
  await call('office_create', deck);
  await call('office_create', { format: 'xlsx', title: 'Notes', sheets: [{ name: 'A', rows: [['x']] }] });
  assert.match(await call('office_outline', {}), /several Office files, so pass artifact_id: #1 "Q3 review" \(pptx\), #2 "Notes" \(xlsx\)/);
  assert.equal(JSON.parse(await call('office_outline', { artifact_id: 2 })).format, 'xlsx');
  assert.match(await call('office_outline', { artifact_id: 1 }, 't2'), /^Error/);
});

test('stripAnchors removes the engine position markers only', async () => {
  assert.equal(
    stripAnchors('<!-- pptx-export:0 -->\n## Slide 1\n\n<!-- docx-story: body body -->\n\n<!-- xlsx-export:1 -->\ntext **bold**\n'),
    '## Slide 1\n\ntext **bold**'
  );
});

test('office_preview returns a picture to models that can see one, and text to the rest', async () => {
  const { call, raw } = await setup();
  await call('office_create', deck);
  const parts = (await raw('office_preview', { page: 2 }, 'anthropic:claude-sonnet-5-5')) as { type: string; text?: string; image_url?: { url: string } }[];
  assert.equal(parts[0].type, 'text');
  assert.match(parts[0].text!, /Slide 2 of 3/);
  assert.equal(parts[1].type, 'image_url');
  const png = Buffer.from(parts[1].image_url!.url.split(',')[1], 'base64');
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.ok(png.length > 2000);
  const text = await raw('office_preview', { page: 2 }, 'openai:gpt-3.5-turbo');
  assert.equal(typeof text, 'string');
  assert.match(text as string, /cannot be shown pictures/);
  assert.match((await raw('office_preview', { page: 9 }, 'anthropic:x')) as string, /Error: There is no slide 9; the deck has 3/);
});

test('office_preview refuses Excel, which has no page view', async () => {
  const { call, raw } = await setup();
  await call('office_create', { format: 'xlsx', title: 'Sheet', sheets: [{ name: 'A', rows: [['x'], [1]] }] });
  assert.match((await raw('office_preview', { artifact_id: 1 }, 'anthropic:x')) as string, /no page view/);
});

test('a blank file the user starts is one the agent can read and fill in, and names never collide', async () => {
  const { store, call } = await setup();
  const start = async (format: 'xlsx' | 'pptx', base: string) => {
    const bytes = await blankOffice(format);

    return (await store.createFile('t1', await store.freeTitle('t1', base, 'file', format), { format, bytes, markdown: await textOf(bytes, format) }));
  };

  const first = await start('xlsx', 'Untitled spreadsheet');
  const second = await start('xlsx', 'Untitled spreadsheet');
  assert.deepEqual([first.title, second.title], ['Untitled spreadsheet', 'Untitled spreadsheet 2']);
  assert.equal((await store.list('t1')).length, 2); // the second did not replace the first
  // with two files the agent must say which; with its id it fills in the user's blank sheet
  assert.match(await call('office_xlsx_write', { cells: [{ cell: 'A1', value: 'x' }] }), /several Office files/);
  assert.match(
    await call('office_xlsx_write', {
      artifact_id: first.id,
      cells: [
        { cell: 'A1', value: 'Region' },
        { cell: 'B1', value: 'Sales' },
        { cell: 'B2', value: 5 }
      ]
    }),
    /Updated #1/
  );
  assert.match((await store.get('t1', first.id))!.markdown, /Region/);
  // a blank deck opens, and is empty rather than carrying placeholder words
  const deckFile = await start('pptx', 'Untitled presentation');
  assert.doesNotMatch(deckFile.markdown, /Click to add/i);
  assert.match(await call('office_outline', { artifact_id: deckFile.id }), /slide/i);
  assert.equal((await store.freeTitle('t1', 'Untitled document', 'doc')), 'Untitled document'); // a Markdown document is a different kind
});

const zipOf = async (store: ArtifactStore) => JSZip.loadAsync((await store.getBytes('t1', 1))!);
const partNames = async (store: ArtifactStore, dir: string) => {
  const zip = await zipOf(store);

  return Object.keys(zip.files).filter((path) => path.startsWith(dir) && !path.endsWith('/') && !path.includes('_rels'));
};

const chart = { type: 'column', labels: ['Q1', 'Q2'], series: [{ name: 'Revenue', values: [1, 2] }] };

test('office_pptx_replace_slide redoes one slide in the deck theme, keeping notes, comments and the other slides', async () => {
  const { store, call } = await setup();
  await call('office_create', { ...deck, theme: 'paper' });
  await call('office_pptx_edit', { edits: [{ op: 'add_comment', slide: 2, author: 'Sam', text: 'Chart this.' }] });
  const result = await call('office_pptx_replace_slide', { slide: 2, spec: { layout: 'chart', title: 'Revenue doubled', chart } });
  assert.match(result, /Replaced slide 2 of #1 .*theme paper.*version 3/);
  const read = JSON.stringify(JSON.parse(await call('office_read', { slide: 2 })));
  assert.match(read, /Revenue doubled/);
  assert.match(read, /Say thanks/);
  assert.doesNotMatch(read, /Renewals up/);
  assert.equal(JSON.parse(await call('office_outline', {})).slides, 3);
  const chartParts = await partNames(store, 'ppt/charts/');
  assert.equal(chartParts.length, 1);
  const commentParts = await partNames(store, 'ppt/comments');
  assert.ok(commentParts.length, 'the comment stays');
  const zip = await zipOf(store);
  assert.match(await zip.file('ppt/slides/slide2.xml')!.async('string'), /<p:bg>.*FBF7F0/s);

  // Away from a chart again: its parts go, and new notes replace the old ones.
  await call('office_pptx_replace_slide', {
    slide: 2,
    spec: {
      layout: 'kpi',
      title: 'Two numbers',
      stats: [
        { value: '18%', label: 'growth' },
        { value: '$4M', label: 'revenue' }
      ],
      notes: 'New notes.'
    }
  });
  const chartPartsAfter = await partNames(store, 'ppt/charts/');
  assert.equal(chartPartsAfter.length, 0);
  const after = JSON.stringify(JSON.parse(await call('office_read', { slide: 2 })));
  assert.match(after, /New notes/);
  assert.doesNotMatch(after, /Say thanks/);
});

test('office_pptx_replace_slide works on a deck it did not design, and refuses what it cannot do', async (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'deck-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, 'dot.png'),
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  );
  const { store, call } = await setup(dir);
  (await store.createFile('t1', 'Mine', { format: 'pptx', bytes: await blankOffice('pptx'), markdown: '' }));
  assert.match(await call('office_pptx_replace_slide', { slide: 1, spec: { layout: 'image', title: 'A dot', image: 'dot.png' } }), /theme clean/);
  const mediaParts = await partNames(store, 'ppt/media/');
  assert.equal(mediaParts.length, 1);
  await call('office_pptx_replace_slide', {
    slide: 1,
    spec: {
      layout: 'table',
      title: 'Numbers',
      rows: [
        ['a', 'b'],
        ['1', '2']
      ]
    }
  });
  const mediaPartsAfter = await partNames(store, 'ppt/media/');
  assert.equal(mediaPartsAfter.length, 0);
  assert.match(JSON.stringify(JSON.parse(await call('office_read', { slide: 1 }))), /Numbers/);
  assert.match(await call('office_pptx_replace_slide', { slide: 5, spec: { layout: 'quote', quote: 'x' } }), /^Error: There is no slide 5/);
  assert.match(await call('office_pptx_replace_slide', { slide: 1, spec: { layout: 'chart', title: 'x' } }), /^Error/);
  assert.equal((await store.get('t1', 1))!.version, 3, 'a refused replacement stores nothing');
});

test('chart labels keep the decimals of the data', async () => {
  assert.equal(numberFormat([1, 2000]), '#,##0');
  assert.equal(numberFormat([1, 1.4, 2]), '#,##0.0');
  assert.equal(numberFormat([0.25, 0.1 + 0.2]), '#,##0.00');
  const { store, call } = await setup();
  await call('office_create', {
    format: 'pptx',
    title: 'C',
    slides: [{ layout: 'chart', title: 'Up', chart: { ...chart, series: [{ name: 'Revenue', values: [1.4, 2] }] } }]
  });
  const zip = await zipOf(store);
  const [part] = await partNames(store, 'ppt/charts/');
  assert.match(await zip.file(part)!.async('string'), /formatCode="#,##0\.0"/);
});

const items = (count: number) => Array.from({ length: count }, (_, i) => ({ title: `Item ${i + 1}`, text: 'Short line', icon: 'rocket' }));

test('every box layout builds with its theme, and passes the layout checks', async () => {
  const { store, call } = await setup();
  const result = await call('office_create', {
    format: 'pptx',
    title: 'Boxes',
    theme: 'forest',
    brand: { accent: '#7A1FA2' },
    slides: [
      { layout: 'title', title: 'Boxes', notes: 'n' },
      { layout: 'agenda', title: 'Agenda', items: items(3) },
      { layout: 'cards', title: 'Cards', items: items(3) },
      { layout: 'process', title: 'Process', items: items(4) },
      { layout: 'timeline', title: 'Timeline', items: items(4) },
      { layout: 'funnel', title: 'Funnel', items: items(4) },
      { layout: 'matrix', title: 'Matrix', xAxis: 'Effort', yAxis: 'Value', items: items(4) },
      {
        layout: 'diagram',
        title: 'Flow',
        nodes: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' }
        ],
        edges: [{ from: 'a', to: 'b', label: 'go' }]
      },
      { layout: 'statement', title: 'One big claim.' },
      { layout: 'closing', title: 'Thanks' }
    ]
  });
  assert.doesNotMatch(result, /reaches off|runs \d+px|overlaps/);
  const slideParts = await partNames(store, 'ppt/slides/');
  assert.equal(slideParts.length, 10);
  const zip = await zipOf(store);
  const theme = await zip.file('ppt/theme/theme1.xml')!.async('string');
  assert.match(theme, /Pengy forest/);
  assert.match(theme, /7A1FA2/);
  assert.match(await call('office_create', { format: 'pptx', title: 'Bad', slides: [{ layout: 'matrix', title: 'x', items: items(3) }] }), /needs 4 items/);
});

test('office_pptx_replace_slide inserts a slide, and hand edits can name the theme colours', async () => {
  const { store, call } = await setup();
  await call('office_create', { ...deck, theme: 'paper' });
  assert.match(
    await call('office_pptx_replace_slide', { slide: 2, insert: true, spec: { layout: 'cards', title: 'Inserted', items: items(2), notes: 'why' } }),
    /Inserted slide 2 .*theme paper/
  );
  await call('office_pptx_replace_slide', { slide: 5, insert: true, spec: { layout: 'statement', title: 'At the end' } });
  const titles = async () => JSON.stringify(JSON.parse(await call('office_outline', {})).outline.slides);
  assert.match(await titles(), /Q3 Review.*Inserted.*Revenue grew.*Thank you.*At the end/);
  assert.match(JSON.stringify(JSON.parse(await call('office_read', { slide: 2 }))), /why/);
  assert.match(
    await call('office_pptx_edit', {
      edits: [
        { op: 'add_text_box', slide: 3, name: 'n', rect: { x: 40, y: 360, width: 200, height: 30 }, text: 'Note', style: { role: 'heading', color: 'accent' } },
        { op: 'add_shape', slide: 3, name: 's', rect: { x: 300, y: 360, width: 30, height: 30 }, geometry: 'ellipse', fill: 'accent2' }
      ]
    }),
    /Updated/
  );
  const zip = await zipOf(store);
  const xml = await zip.file('ppt/slides/slide2.xml')!.async('string');
  assert.match(xml, /B4491F/);
  assert.match(xml, /3C7A6B/);
});

test('office_create builds on the user template, keeping its layouts and colours', async (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'tpl-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const made = await buildDeck({ theme: 'editorial', slides: [{ layout: 'bullets', title: 'Sample slide', bullets: ['sample'], notes: 'sample notes' }] });
  const tpl = await JSZip.loadAsync(made);
  // A file from elsewhere has no mark of ours.
  const themeXml = await tpl.file('ppt/theme/theme1.xml')!.async('string');
  tpl.file('ppt/theme/theme1.xml', themeXml.replace('Pengy editorial', 'Acme'));
  writeFileSync(join(dir, 'brand.potx'), await tpl.generateAsync({ type: 'nodebuffer' }));
  const { store, call } = await setup(dir);
  await call('office_create', { ...deck, template: 'brand.potx' });
  const outline = await call('office_outline', {});
  assert.equal(JSON.parse(outline).slides, 3);
  assert.doesNotMatch((await store.get('t1', 1))!.markdown, /Sample slide/);
  assert.match(JSON.stringify(JSON.parse(await call('office_read', { slide: 2 }))), /Say thanks/);
  const zip = await zipOf(store);
  assert.match(await zip.file('ppt/theme/theme1.xml')!.async('string'), /Pengy template-FFFFFF.*C8102E/s);
  assert.match(await call('office_pptx_replace_slide', { slide: 2, spec: { layout: 'cards', title: 'Again', items: items(2) } }), /theme template/);
  assert.match(await call('office_create', { ...deck, title: 'No', template: 'missing.pptx' }), /No template/);
});

test('office_preview without a page shows every slide at once', async () => {
  const { call, raw } = await setup();
  await call('office_create', deck);
  const parts = (await raw('office_preview', {}, 'anthropic:x')) as { type: string; text?: string }[];
  assert.match(parts[0].text!, /3 of 3 slides/);
  assert.equal(parts[1].type, 'image_url');
  const created = (await raw('office_create', { ...deck, title: 'Seen' }, 'anthropic:x')) as { type: string }[];
  assert.equal(created[1].type, 'image_url');
});

test('office_create fills a blank file the user started without being asked to replace it', async () => {
  const db = new DatabaseSync(':memory:');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(wrapSqliteDatabase(db));
  const create = officeTools(store).find((tool) => tool.name === 'office_create')!;
  for (const format of ['pptx', 'xlsx'] as const) {
    const bytes = await blankOffice(format);
    (await store.createFile('t1', 'Untitled', { format, bytes, markdown: await textOf(bytes, format) }));
    const body = format === 'pptx' ? { slides: [{ layout: 'title', title: 'Hi' }] } : { sheets: [{ name: 'A', rows: [['x']] }] };
    assert.match(String(await create.invoke({ format, title: 'Untitled', ...body } as never, { configurable: { thread_id: 't1' } })), /^Replaced /);
  }
});
