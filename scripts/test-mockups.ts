import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { a2uiLinkMarker, getAtPath, parseA2UI, parseA2UILink, resolveBinding, serializeA2UI, setAtPath } from '../contrib/a2ui/common/surface';
import { buildMockupSrcDoc, htmlLinkMarker, MOCKUP_CSP, parseHtmlLink, validateHtml } from '../contrib/html/common/html';
import { ArtifactStore } from '../src/main/artifacts';
import { wrapSqliteDatabase } from '../src/main/persistence/sqlite-dialect';
import { migrateDatabase } from '../src/main/migrations';

let pass = 0;
const ok = (name: string, fn: () => void) => {
  fn();
  pass++;
  console.log(`ok  ${name}`);
};

ok('a2ui serialize + parse valid surface', () => {
  const json = serializeA2UI({
    root: 'root',
    components: [
      { id: 'root', type: 'Card', props: { title: 'Settings' }, children: ['name'] },
      { id: 'name', type: 'TextField', props: { label: 'Name', value: '@user.name' } }
    ],
    // oxlint-disable-next-line id-denylist -- `data` is the A2UI data model's field name
    data: { user: { name: 'Ada' } }
  });
  const parsed = parseA2UI(json);
  assert.equal(parsed.root, 'root');
  assert.equal(parsed.components.length, 2);
  assert.equal(resolveBinding('@user.name', parsed.data!), 'Ada');
});

ok('a2ui rejects unknown component type', () => {
  assert.throws(() => parseA2UI(JSON.stringify({ root: 'x', components: [{ id: 'x', type: 'ScriptTag' }] })), /unsupported type/i);
});

ok('a2ui rejects missing child reference', () => {
  assert.throws(() => parseA2UI(JSON.stringify({ root: 'r', components: [{ id: 'r', type: 'Column', children: ['ghost'] }] })), /unknown child/i);
});

ok('a2ui repairs unescaped quotes inside string values', () => {
  const broken = `{"root":"r","components":[{"id":"r","type":"Text","props":{"text":"He said "hello" and left"}}]}`;
  const parsed = parseA2UI(broken);
  assert.equal(parsed.components[0].props!.text, 'He said "hello" and left');
});

ok('a2ui repairs trailing commas, single quotes, unquoted keys, and fences', () => {
  const broken = "```json\n{'root': 'r', components: [{'id': 'r', 'type': 'Stat', 'props': {'label': 'Q1', 'value': 3,}},]}\n```";
  const parsed = parseA2UI(broken);
  assert.equal(parsed.root, 'r');
  assert.equal(parsed.components[0].props!.label, 'Q1');
});

ok('a2ui repairs truncated surfaces', () => {
  const broken = '{"root":"r","components":[{"id":"r","type":"Card","props":{"title":"Dash';
  const parsed = parseA2UI(broken);
  assert.equal(parsed.root, 'r');
  assert.equal(parsed.components[0].props!.title, 'Dash');
});

ok('a2ui still rejects hopeless JSON with the original message', () => {
  assert.throws(() => parseA2UI('{:"'), /Invalid A2UI JSON/);
});

ok('a2ui validator gives precise, retryable feedback messages', () => {
  assert.throws(
    () =>
      serializeA2UI({
        root: 'r',
        components: [
          { id: 'a', type: 'Text' },
          { id: 'a', type: 'Text' }
        ]
      }),
    /Duplicate component id "a"/
  );
  assert.throws(() => serializeA2UI({ root: 'r', components: [{ id: 'r', type: 'Column', children: ['ghost'] }] }), /unknown child "ghost"/);
  assert.throws(() => serializeA2UI({ root: 'gone', components: [{ id: 'r', type: 'Text' }] }), /Root component "gone" does not exist/);
});

ok('a2ui chat event surface round-trips through parseA2UI', () => {
  // Exactly what the run loop emits for a successful a2ui_show call.
  const args = {
    title: 'Key metrics',
    root: 'r',
    components: [
      { id: 'r', type: 'Card', props: { title: 'Pricing' }, children: ['s'] },
      { id: 's', type: 'Stat', props: { label: 'MRR', value: 1200 } }
    ],
    // oxlint-disable-next-line id-denylist -- `data` is the A2UI data model's field name
    data: {}
  };
  // oxlint-disable-next-line id-denylist -- `data` is the A2UI data model's field name
  const surface = JSON.stringify({ title: args.title, root: args.root, components: args.components, data: args.data });
  const parsed = parseA2UI(surface);
  assert.equal(parsed.title, 'Key metrics');
  assert.equal(parsed.root, 'r');
  assert.equal(parsed.components.length, 2);
});

ok('a2ui data path get/set', () => {
  const d1 = { user: { name: 'Ada', role: 'admin' } };
  assert.equal(getAtPath(d1, '@user.role'), 'admin');
  const d2 = setAtPath(d1, '@user.name', 'Grace');
  assert.equal(getAtPath(d2, 'user.name'), 'Grace');
  assert.equal(getAtPath(d1, 'user.name'), 'Ada');
});

ok('a2ui link marker round-trip', () => {
  const marker = a2uiLinkMarker(7, 'Billing Dashboard');
  assert.equal(marker, '[[a2ui:7|Billing Dashboard]]');
  assert.deepEqual(parseA2UILink(marker), { id: 7, title: 'Billing Dashboard' });
  assert.deepEqual(parseA2UILink('\\[\\[a2ui:12\\|Stats\\]\\]'), { id: 12, title: 'Stats' });
});

ok('html link marker round-trip', () => {
  const marker = htmlLinkMarker(3, 'Landing Hero');
  assert.equal(marker, '[[html:3|Landing Hero]]');
  assert.deepEqual(parseHtmlLink(marker), { id: 3, title: 'Landing Hero' });
  assert.equal(parseHtmlLink('not a link'), null);
});

ok('html buildMockupSrcDoc wraps fragment with strict CSP', () => {
  const doc = buildMockupSrcDoc('<h1>Hello</h1>');
  assert.ok(doc.startsWith('<!doctype html>'));
  assert.ok(doc.includes(MOCKUP_CSP));
  assert.ok(doc.includes('<h1>Hello</h1>'));
});

ok('html buildMockupSrcDoc overrides agent CSP meta tag', () => {
  const doc = buildMockupSrcDoc('<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src *"></head><body>Hi</body></html>');
  assert.ok(!doc.includes('default-src *'));
  assert.ok(doc.includes(MOCKUP_CSP));
});

ok('html validateHtml rejects blank input', () => {
  assert.throws(() => validateHtml('   '), /empty/i);
  assert.equal(validateHtml(' <div>ok</div> '), '<div>ok</div>');
});

{
  const db = new DatabaseSync(':memory:');
  migrateDatabase(db);
  db.exec("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 't', 'm', 1, 1)");
  const store = new ArtifactStore(wrapSqliteDatabase(db));
  const ui = await store.create('t1', 'Signup', JSON.stringify({ root: 'r', components: [{ id: 'r', type: 'Text', props: { text: 'Hi' } }] }), { kind: 'a2ui' });
  const html = await store.create('t1', 'Signup', '<div>Mockup</div>', { kind: 'html' });
  assert.equal(ui.kind, 'a2ui');
  assert.equal(html.kind, 'html');
  assert.notEqual(ui.id, html.id);
  const list = await store.list('t1');
  assert.equal(list.length, 2);
  assert.equal(list.find((artifact) => artifact.id === ui.id)?.kind, 'a2ui');
  assert.equal(list.find((artifact) => artifact.id === html.id)?.kind, 'html');
  assert.equal((await store.get('t1', ui.id))?.kind, 'a2ui');
  assert.equal((await store.get('t1', html.id))?.kind, 'html');
  console.log('ok  ArtifactStore preserves a2ui and html kinds separately');
  pass++;
}

console.log(`\n${pass} checks passed.`);
