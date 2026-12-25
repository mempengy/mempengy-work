import type { Block } from '../src/shared/transcript';
import assert from 'node:assert/strict';
import { groupBlocks, summarize } from '../src/renderer/src/groups';
import { fillChatSlots } from '../src/renderer/src/chat-slots';

// The browser names its own group.
fillChatSlots({ toolGroups: [{ prefix: 'browser_', label: (count) => `Used the browser ${count}×`, includesFailed: true }] });

type ToolBlock = Extract<Block, { kind: 'tool' }>;

let id = 0;
const tool = (name: string, state: ToolBlock['state'] = 'done'): ToolBlock => ({
  id: ++id,
  kind: 'tool',
  callId: String(id),
  name,
  args: {},
  state,
  sub: false
});
const text = (): Block => ({ id: ++id, kind: 'text', text: 'hi', streaming: false });

const items = groupBlocks([text(), tool('execute'), tool('execute'), tool('browser_navigate'), text(), tool('execute'), text()]);
assert.deepEqual(
  items.map((i) => i.kind + (i.kind === 'group' ? i.items.length : '')),
  ['block', 'group3', 'block', 'block', 'block'],
  'two+ fold, one stays plain'
);

const art = groupBlocks([tool('execute'), tool('execute'), tool('artifact_create'), tool('execute'), tool('execute')]);
assert.deepEqual(
  art.map((i) => i.kind),
  ['group', 'block', 'group'],
  'artifact_create splits groups and stays standalone'
);

const artEdit = groupBlocks([tool('execute'), tool('artifact_edit'), tool('read_file')]);
assert.deepEqual(
  artEdit.map((i) => i.kind),
  ['group'],
  'artifact_edit stays grouped'
);

const plan = groupBlocks([tool('read_file'), { id: 99, kind: 'plan', todos: [] } as Block, tool('read_file')]);
assert.deepEqual(
  plan.map((i) => i.kind),
  ['block', 'block', 'block']
);

assert.equal(
  summarize([tool('execute'), tool('execute'), tool('write_file'), tool('browser_click'), tool('foo', 'error')]),
  'Ran 2 commands · Changed 1 file · Used the browser 1× · 1 failed'
);
console.log('groups: all checks passed');
