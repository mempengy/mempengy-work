import { test } from 'node:test';
import assert from 'node:assert/strict';
import { a2uiShowTool } from '@mempengy/features/a2ui/server/tools';
import { a2ui } from '@mempengy/shared/features/a2ui/shared';

const surface = { title: 'KPIs', root: 'r', components: [{ id: 'r', type: 'Text', props: { text: 'Hi' } }] };

const run = (args: object) =>
  a2uiShowTool().invoke({ name: 'a2ui_show', args, id: 'call-1', type: 'tool_call' }) as Promise<{ content: string; artifact?: unknown }>;

test('a visual shown in the chat comes back as a view of the a2ui feature, with the surface as its payload', async () => {
  const message = await run(surface);

  assert.match(message.content, /^Rendered the visual in chat/);
  const view = (message.artifact as { chatView: { feature: string; payload: string } }).chatView;
  assert.equal(view.feature, 'a2ui');
  assert.equal(JSON.parse(view.payload).root, 'r');
});

test('a broken surface is an error the model can fix, and shows nothing', async () => {
  const message = await run({ ...surface, root: 'missing' });

  assert.match(message.content, /^Error: /);
  assert.equal(message.artifact, undefined);
});

test('the manifest says the tool draws in the chat, so its call keeps no row of its own', () => {
  assert.equal(a2ui.tools?.['a2ui_show']?.chatView, true);
});
