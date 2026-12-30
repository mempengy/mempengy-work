// Run: npm test
import './page-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityPeekItem, groupBlocks, groupMs, summarize, toolMs, type GroupItem } from '@mempengy/ui/groups';
import type { Block } from '@mempengy/shared/transcript';
import { fillChatSlots } from '@mempengy/ui/chat-slots';
import { provideFeatures } from '@mempengy/ui/contrib-host/registry';
import { rendererFeatures } from '@mempengy/features/renderer';
import { HUDDLE_TOOL_SLOTS } from '@mempengy/features/huddle/window/tool-words';

provideFeatures(rendererFeatures); // the window hands the features in when it starts
fillChatSlots(HUDDLE_TOOL_SLOTS); // the huddle fills these when the window starts

let nextId = 1;
const id = () => nextId++;
const thought = (ms?: number, streaming = false): Extract<Block, { kind: 'thought' }> => ({
  id: id(),
  kind: 'thought',
  text: 'thinking...',
  streaming,
  startedAt: 0,
  ms
});
const tool = (name: string, state: Extract<Block, { kind: 'tool' }>['state'] = 'done'): Extract<Block, { kind: 'tool' }> => ({
  id: id(),
  kind: 'tool',
  callId: `c-${nextId}`,
  name,
  args: {},
  state,
  sub: false
});
const text = (body: string): Block => ({ id: id(), kind: 'text', text: body, streaming: false });
const user = (body: string): Block => ({ id: id(), kind: 'user', text: body });
const approval = (status: 'pending' | 'approved' | 'rejected' | 'edited'): Block => ({ id: id(), kind: 'approval', requests: [], status });
const plan = (): Block => ({ id: id(), kind: 'plan', todos: [] });

test('groups interleaved thought and tool blocks into a single group', () => {
  const blocks: Block[] = [user('hi'), thought(2000), tool('read_file'), thought(3000), tool('bash'), tool('edit_file'), text('done')];
  const grouped = groupBlocks(blocks);
  assert.equal(grouped.length, 3);
  assert.equal(grouped[0].kind, 'block');
  assert.equal(grouped[1].kind, 'group');
  if (grouped[1].kind === 'group') {
    assert.equal(grouped[1].items.length, 5);
    assert.deepEqual(
      grouped[1].items.map((i) => i.kind),
      ['thought', 'tool', 'thought', 'tool', 'tool']
    );
  }

  assert.equal(grouped[2].kind, 'block');
});

test('leaves a single thought or single tool ungrouped', () => {
  const grouped = groupBlocks([user('a'), thought(1000), text('b'), tool('read_file'), text('c')]);
  assert.ok(grouped.every((it) => it.kind === 'block'));
  assert.equal(grouped.length, 5);
});

test('groups consecutive thoughts without tools', () => {
  const grouped = groupBlocks([thought(1500), thought(2500)]);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].kind, 'group');
  if (grouped[0].kind === 'group') {
    assert.equal(grouped[0].items.length, 2);
  }
});

test('approved approvals do not split a group, but other approval statuses do', () => {
  const uninterrupted = groupBlocks([thought(1000), tool('bash'), approval('approved'), tool('read_file')]);
  assert.equal(uninterrupted.length, 1);
  assert.equal(uninterrupted[0].kind, 'group');
  if (uninterrupted[0].kind === 'group') {
    assert.equal(uninterrupted[0].items.length, 3);
  }

  for (const status of ['pending', 'rejected', 'edited'] as const) {
    const split = groupBlocks([thought(1000), tool('bash'), approval(status), tool('read_file'), tool('ls')]);
    assert.deepEqual(
      split.map((i) => i.kind),
      ['group', 'block', 'group'],
      `status=${status}`
    );
  }
});

test('artifact_create breaks groups, while artifact_edit and other artifact tools stay grouped', () => {
  const withArtifactEdit = groupBlocks([thought(1000), tool('read_file'), tool('artifact_edit'), tool('artifact_section'), tool('grep')]);
  assert.equal(withArtifactEdit.length, 1);
  assert.equal(withArtifactEdit[0].kind, 'group');
  if (withArtifactEdit[0].kind === 'group') {
    assert.equal(withArtifactEdit[0].items.length, 5);
  }

  const breakers: Block[] = [text('mid'), plan(), tool('artifact_create'), tool('task')];
  for (const breaker of breakers) {
    const grouped = groupBlocks([thought(1000), tool('read_file'), breaker, tool('grep'), thought(1000)]);
    assert.deepEqual(
      grouped.map((i) => i.kind),
      ['group', 'block', 'group'],
      `breaker=${breaker.kind}`
    );
  }
});

/** A finished call that ran between two moments. */
const timed = (name: string, startedAt: number, endedAt: number, extra: Partial<Extract<Block, { kind: 'tool' }>> = {}) => ({
  ...tool(name),
  startedAt,
  endedAt,
  ...extra
});

test('summarize counts what was done, and says apart what failed or was stopped', () => {
  const mixed: GroupItem[] = [
    { ...tool('read_file'), args: { file_path: '/a.ts' } },
    { ...tool('read_file'), args: { file_path: '/a.ts' } },
    tool('ls'),
    tool('grep'),
    tool('glob'),
    tool('bash', 'error'),
    tool('bash_start'),
    { ...tool('edit_file'), args: { file_path: '/a.ts' } },
    { ...tool('edit_file'), args: { file_path: '/a.ts' } },
    { ...tool('edit_file', 'error'), args: { file_path: '/b.ts' } },
    tool('write_file', 'stopped')
  ];
  assert.equal(summarize(mixed), 'Ran 2 commands · Changed 1 file · Read 1 file · Searched 2 times · Listed 1 folder · 2 failed · 1 stopped');
});

test('summarize names hatched experts and a lone other call', () => {
  assert.equal(summarize([tool('huddle_experts'), tool('huddle_hatch'), tool('huddle_hatch')]), 'Hatched 2 experts · Checked the experts');
  assert.equal(summarize([tool('web_fetch'), tool('huddle_experts')]), '2 other calls');
});

test('summarize gives the time of the whole group, not only of its thoughts', () => {
  const thinking = { ...thought(2000), startedAt: 1000 };
  assert.equal(summarize([thinking, timed('bash', 5000, 126_000)]), 'Ran for 2m 5s · Ran 1 command');
  assert.equal(summarize([thinking, { ...thought(4000), startedAt: 3000 }]), 'Thought for 6s');
  assert.equal(summarize([thought(900), tool('read_file')]), 'Read 1 file');
  assert.equal(summarize([thought(300), thought(200)]), 'Thought');
});

test('time spent waiting for approval is not work, and calls that asked together waited once', () => {
  const wait = { from: 2000, to: 62_000 };
  const first = timed('bash', 1000, 64_000, { wait });
  const second = timed('bash', 1000, 65_000, { wait });
  assert.equal(toolMs(first), 3000);
  assert.equal(groupMs([first, second]), 4000);
  assert.equal(toolMs(tool('bash')), undefined);
});

test('activityPeekItem returns trailing thought instead of earlier tool, and prefers live items', () => {
  const t1 = thought(1000);
  const webFetch = tool('web_fetch', 'done');
  const t2 = thought(undefined, true);
  assert.equal(activityPeekItem([t1, webFetch, t2]), t2);

  const t2Done = thought(500, false);
  assert.equal(activityPeekItem([t1, webFetch, t2Done]), t2Done);

  const runningRead = tool('read_file', 'running');
  assert.equal(activityPeekItem([t1, runningRead, webFetch]), runningRead);

  assert.equal(activityPeekItem([t1]), t1);
  assert.equal(activityPeekItem([webFetch]), webFetch);
});
