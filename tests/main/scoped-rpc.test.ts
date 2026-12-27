import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePlaceId, scopeIdForOwner } from '../../src/shared/place-id';
import { remoteArguments, remoteResult, scopeRemoteEvent } from '../../src/main/remote/scoped-rpc';
import { placeForCall } from '../../src/shared/place-rpc';

test('remote calls unwrap only IDs belonging to the destination place', () => {
  const project = encodePlaceId({ placeId: 'cloud', id: 'project' });
  const workspace = encodePlaceId({ placeId: 'cloud', id: 'workspace' });
  const other = encodePlaceId({ placeId: 'other', id: 'project' });
  assert.deepEqual(remoteArguments('cloud', 'threads:create', [project, project, workspace]), [project, 'project', 'workspace']);
  assert.equal(placeForCall('threads:create', [other, project, workspace]), 'cloud');
  assert.equal(placeForCall('chat:submit', ['local-thread', other, []]), null);
  assert.throws(() => placeForCall('threads:move', [project, other]));
  assert.throws(() => placeForCall('threads:move', ['local-thread', project]));
  assert.throws(() => remoteArguments('cloud', 'threads:move', [project, other]));
  assert.throws(() => remoteArguments('cloud', 'threads:move', [project, 'local-project']));
  assert.throws(() => remoteArguments('cloud', 'projects:update', [project, { workspaceId: 'local-workspace' }]));
  assert.deepEqual(remoteArguments('cloud', 'projects:update', [project, { name: other, workspaceId: workspace }]), [
    'project',
    { name: other, workspaceId: 'workspace' }
  ]);
});

test('feature calls follow their entity instead of the focused host and preserve ID-shaped text', () => {
  const thread = encodePlaceId({ placeId: 'cloud', id: 'thread' });
  const tab = scopeIdForOwner(thread, 'tab');
  assert.deepEqual(remoteArguments('cloud', 'contrib:browser:open', [thread, tab]), ['thread', 'tab']);
  const text = encodePlaceId({ placeId: 'other', id: 'text' });
  assert.equal(placeForCall('contrib:browser:close', [tab], 'other'), 'cloud');
  assert.equal(placeForCall('contrib:browser:close', ['local-tab'], 'cloud'), null);
  assert.equal(placeForCall('contrib:codegraph:setDirName', [text], 'cloud'), 'cloud');
  assert.deepEqual(remoteArguments('cloud', 'contrib:scratchpad:write', [tab, text]), ['tab', text]);
  assert.throws(() => placeForCall('contrib:huddle:stopFollowUp', [tab, text]));
  assert.throws(() => remoteArguments('cloud', 'contrib:browser:navigate', ['local-tab', 'url']));
});

test('scopes chat event IDs without changing the message', () => {
  const event = { threadId: 'thread', seq: 1, at: 1, item: { kind: 'user', text: 'thread' } };
  const scoped = scopeRemoteEvent('cloud', 'chat:delta', event) as typeof event;
  assert.equal(scoped.threadId, encodePlaceId({ placeId: 'cloud', id: 'thread' }));
  assert.equal(scoped.item.text, 'thread');
  assert.equal(event.threadId, 'thread');
});

test('scopes attachments on input, snapshots and live messages', () => {
  const attachment = { id: 'a', name: 'a.txt', kind: 'text' as const, mime: 'text/plain', size: 1 };
  const scoped = remoteResult('cloud', 'attachments:add', attachment) as typeof attachment;
  const thread = encodePlaceId({ placeId: 'cloud', id: 'thread' });
  assert.deepEqual(remoteArguments('cloud', 'chat:submit', [thread, 'hello', [scoped]]), ['thread', 'hello', [attachment]]);
  assert.throws(() => remoteArguments('cloud', 'chat:submit', [thread, 'hello', [attachment]]));
  const snapshot = { seq: 1, state: { seq: 1, status: 'idle', blocks: [{ id: 1, kind: 'user', text: 'hello', attachments: [attachment] }] } };
  const converted = remoteResult('cloud', 'chat:snapshot', snapshot) as typeof snapshot;
  assert.equal(converted.state.blocks[0].attachments[0].id, scoped.id);
  const event = { threadId: 'thread', seq: 2, at: 1, item: { kind: 'user', text: 'hello', attachments: [attachment] } };
  const convertedEvent = scopeRemoteEvent('cloud', 'chat:delta', event) as typeof event;
  assert.equal(convertedEvent.item.attachments[0].id, scoped.id);
});

test('remote library results scope workspace identities without altering names', () => {
  const tree = { workspaces: [{ id: 'w', name: 'w', createdAt: 1 }], projects: [] };
  const result = remoteResult('cloud', 'workspaces:list', tree) as typeof tree;
  assert.equal(result.workspaces[0].id, encodePlaceId({ placeId: 'cloud', id: 'w' }));
  assert.equal(result.workspaces[0].name, 'w');
});

test('an absent destination differs from an explicit local owner, including nested instruction targets', () => {
  const target = { kind: 'project', projectId: 'local' };
  assert.equal(placeForCall('settings:get', []), undefined);
  assert.equal(placeForCall('usage:chat', ['local']), null);
  assert.equal(placeForCall('instructions:saveProject', ['text', target], 'cloud'), null);
  assert.throws(() => remoteArguments('cloud', 'instructions:saveProject', ['text', target]));
  const projectId = encodePlaceId({ placeId: 'cloud', id: 'project' });
  assert.deepEqual(remoteArguments('cloud', 'instructions:saveProject', [projectId, { kind: 'project', projectId }]), [
    projectId,
    { kind: 'project', projectId: 'project' }
  ]);
  assert.throws(() => placeForCall('instructions:project', []));
});

test('feature contracts scope nested member IDs, keyed names and events while preserving unrelated fields', () => {
  const member = encodePlaceId({ placeId: 'cloud', id: 'member' });
  const huddle = { id: 'room', members: [{ threadId: 'member', name: 'member' }], questions: [], claims: [] };
  for (const method of ['get', 'start', 'add', 'remove']) {
    const result = remoteResult('cloud', `contrib:huddle:${method}`, huddle) as typeof huddle;
    assert.equal(result.members[0].threadId, member);
    assert.equal(result.members[0].name, 'member');
    assert.equal(result.id, 'room');
  }

  assert.deepEqual(remoteResult('cloud', 'contrib:huddle:names', { member: 'Reviewer' }), { [member]: 'Reviewer' });
  assert.deepEqual(remoteArguments('cloud', 'contrib:huddle:stopFollowUp', [member, member]), ['member', 'member']);
  const event = { feature: 'scratchpad', name: 'changed', payload: { threadId: 'member', text: 'member' } };
  assert.deepEqual(scopeRemoteEvent('cloud', 'contrib:event', event), { ...event, payload: { threadId: member, text: 'member' } });
  const unrelated = { feature: 'code-review', name: 'localCommentAdded', payload: { threadId: 'comment', url: 'example', id: 'id' } };
  assert.deepEqual(scopeRemoteEvent('cloud', 'contrib:event', unrelated), unrelated);
  assert.equal(huddle.members[0].threadId, 'member');
});
