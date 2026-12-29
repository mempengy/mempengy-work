import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createVisualsData, type VisualsDatabase } from '@mempengy/features/visuals/data/database';
import { ShownStore } from '@mempengy/features/visuals/server/store';
import { schema as visualsSchema } from '@mempengy/features/visuals/data/schema';
import { storageRegistry } from '@mempengy/core/storage';
import { openFeatureFixture } from '../support/db-fixture';
import { frameCsp } from '@mempengy/core/frame-policy';
import { showTools } from '@mempengy/features/visuals/server/tools';
import { applyEvent, emptyState } from '@mempengy/shared/transcript';
import { shownUrl, type Shown } from '@mempengy/shared/features/visuals/common/shown';
import { decide, type Context } from '@mempengy/shared/policy';
import { openStores } from '../support/stores';

function setup() {
  const work = mkdtempSync(join(tmpdir(), 'pengy-show-'));
  mkdirSync(join(work, 'out', 'lib'), { recursive: true });
  writeFileSync(join(work, 'out', 'index.html'), '<body>hi</body>');
  writeFileSync(join(work, 'out', 'lib', 'a b.js'), '1');
  writeFileSync(join(work, 'plot.png'), 'png');
  writeFileSync(join(work, '.env'), 'KEY=1');
  writeFileSync(join(work, 'secret.html'), 'outside the page folder');
  const outside = mkdtempSync(join(tmpdir(), 'pengy-out-'));
  writeFileSync(join(outside, 'x.png'), 'x');
  symlinkSync(join(outside, 'x.png'), join(work, 'link.png'));
  const { db } = openFeatureFixture<VisualsDatabase>(visualsSchema);
  const store = new ShownStore(createVisualsData({ db, blobs: storageRegistry.createLazyBlobStore('memory:'), ownerId: 'local' }));
  const [image, frame] = showTools(store);
  const run = async (tool: typeof image | typeof frame, args: object) => {
    const message = (await (tool as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(
      { type: 'tool_call', id: 'c', name: tool.name, args },
      { configurable: { thread_id: 't1', workspace: work } }
    )) as unknown as { content: string; artifact?: { chatView: { feature: string; payload: string } } };
    const view = message.artifact?.chatView;

    return { text: message.content, show: view ? (JSON.parse(view.payload) as Shown) : undefined, feature: view?.feature };
  };

  return { store, run, image, frame };
}

test('a page is copied in with its files and served offline, and nothing else is', async () => {
  const { store, run, frame } = setup();
  const { show, text } = await run(frame, { title: 'Demo', path: 'out/index.html', files: ['out/lib/a b.js'], height: 9000 });
  assert.match(text, /^Shown to the user\. .*do not add a link, marker/);
  assert.equal(show!.height, 720);
  const page = await store.respond(shownUrl(show!));
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('content-security-policy'), frameCsp(show!.id));
  assert.match(await page.text(), /^<!doctype html><body>hi<\/body><script>.*pengyHeight/);
  assert.equal((await store.respond(shownUrl({ id: show!.id, entry: 'lib/a b.js' }))).status, 200);
  for (const name of ['../meta.json', '%2e%2e%2fmeta.json', 'meta.json', 'secret.html']) {
    assert.equal((await store.respond(`com.mempengy.work.frame://${show!.id}/${name}`)).status, 404, name);
  }
});

test('the page policy names no web address', () => {
  assert.doesNotMatch(frameCsp('x'), /https?:|wss?:|\*/);
});

test('files outside the folders, secrets and files beside the page are refused', async () => {
  const { run, image, frame } = setup();
  for (const path of ['../x.png', 'link.png', '.env', 'missing.png', 'out/index.html']) {
    const result = await run(image, { path, alt: 'a' });
    assert.match(result.text, /^Error: /, path);
    assert.equal(result.show, undefined);
  }

  const refused = await run(frame, { title: 't', path: 'out/index.html', files: ['secret.html'] });
  assert.match(refused.text, /same folder as the page/);
  const shownImage = await run(image, { path: 'plot.png', alt: 'a plot' });
  assert.equal(shownImage.show!.kind, 'image');
});

test('what was shown lasts while any chat refers to it', async () => {
  const { store, run, image } = setup();
  const { show } = await run(image, { path: 'plot.png', alt: 'a' });
  const { threads, transcripts } = openStores();
  const chat = (await threads.create(null, 'm')).id;
  await transcripts.appendEvent(chat, { type: 'chat_view', feature: 'visuals', payload: JSON.stringify(show) });
  const status = async () => (await store.respond(shownUrl(show!))).status;
  await store.prune(
    () => false,
    (id) => transcripts.mentions(id)
  );
  assert.equal(await status(), 200);
  await threads.delete(chat);
  await store.prune(
    () => false,
    (id) => transcripts.mentions(id)
  );
  assert.equal(await status(), 404);
});

test('the event becomes a block in the chat that the visuals draw', async () => {
  const { run, image } = setup();
  const { show, feature } = await run(image, { path: 'plot.png', alt: 'a plot' });
  const payload = JSON.stringify(show);
  assert.equal(feature, 'visuals');
  assert.deepEqual(applyEvent(emptyState(), { type: 'chat_view', feature: 'visuals', payload }, 0).blocks, [
    { id: 1, kind: 'chat_view', feature: 'visuals', payload }
  ]);
});

test('showing never asks, in any mode or while planning', () => {
  const context: Context = {
    mode: 'ask',
    planning: true,
    sandboxOn: true,
    network: false,
    unsandboxed: false,
    sensitivePath: false,
    readOnly: false,
    allowlisted: false,
    destructive: false,
    awaitsAnswer: false
  };
  for (const tool of ['show_image', 'show_frame']) {
    for (const mode of ['ask', 'edits', 'auto'] as const) {
      assert.equal(decide(tool, 'work', { ...context, mode }), 'allow');
    }
  }
});
