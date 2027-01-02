import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePlaceId, scopeIdForOwner } from '@mempengy/shared/place-id';
import { remoteArguments, remoteResult, scopeRemoteEvent } from '@mempengy/core/remote/scoped-rpc';
import { placeForCall } from '@mempengy/shared/place-rpc';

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

test('scopes feature chat identities in live events, snapshots and resets', () => {
  const member = encodePlaceId({ placeId: 'cloud', id: 'member' });
  const post = { type: 'feature', feature: 'huddle', name: 'post', body: { from: 'agent:member', text: 'member' } };
  const block = { id: 1, kind: 'feature', feature: 'huddle', name: 'post', body: post.body };
  const state = { blocks: [block], subs: { sub: { blocks: [block] } } };
  const event = { threadId: 'thread', item: { kind: 'event', event: post } };
  const converted = scopeRemoteEvent('cloud', 'chat:delta', event) as typeof event;
  assert.equal(converted.item.event.body.from, `agent:${member}`);
  assert.equal(converted.item.event.body.text, 'member');
  const history = remoteResult('cloud', 'threads:load', [{ kind: 'event', event: post }]) as { event: typeof post }[];
  assert.equal(history[0].event.body.from, `agent:${member}`);
  const draft = { ...post, name: 'draft' };
  const convertedDraft = scopeRemoteEvent('cloud', 'chat:delta', { ...event, item: { kind: 'event', event: draft } }) as typeof event;
  assert.equal(convertedDraft.item.event.body.from, `agent:${member}`);
  const unrelated = { ...post, feature: 'unknown' };
  const convertedUnrelated = scopeRemoteEvent('cloud', 'chat:delta', { ...event, item: { kind: 'event', event: unrelated } }) as typeof event;
  assert.deepEqual(convertedUnrelated.item.event, unrelated);
  const snapshot = remoteResult('cloud', 'chat:snapshot', { state }) as { state: typeof state };
  assert.equal(snapshot.state.blocks[0].body.from, `agent:${member}`);
  assert.equal(snapshot.state.subs.sub.blocks[0].body.from, `agent:${member}`);
  const reset = scopeRemoteEvent('cloud', 'chat:delta', { threadId: 'thread', item: { kind: 'reset', state } }) as { item: { state: typeof state } };
  assert.equal(reset.item.state.blocks[0].body.from, `agent:${member}`);
  const live = { ...post, name: 'state', body: { huddle: { members: [{ threadId: 'member' }], questions: [], claims: [] } } };
  const scopedLive = scopeRemoteEvent('cloud', 'chat:delta', { threadId: 'thread', item: { kind: 'event', event: live } }) as typeof event;
  assert.equal((scopedLive.item.event.body as unknown as { huddle: { members: { threadId: string }[] } }).huddle.members[0].threadId, member);
  assert.equal(post.body.from, 'agent:member');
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

test('every core channel declares where it goes, and ID arguments follow their entry kind', async () => {
  const { coreRouting } = await import('@mempengy/shared/ipc/routing');
  const { routingOf } = await import('@mempengy/shared/place-rpc');
  const cloudId = encodePlaceId({ placeId: 'cloud', id: 'thing' });
  for (const [channel, routing] of Object.entries(coreRouting)) {
    assert.equal(routingOf(channel), routing);
    if (routing.destination === 'localOnly') {
      assert.equal(routing.ids, undefined, `${channel} never leaves this computer, so it has no identifiers to route by`);
      continue;
    }

    for (const index of routing.ids ?? []) {
      const args: unknown[] = [];
      args[index] = cloudId;
      assert.equal(placeForCall(channel, args), 'cloud', `${channel} argument ${index}`);
      assert.equal(remoteArguments('cloud', channel, args)[index], 'thing', `${channel} argument ${index}`);
    }
  }
});

test('a channel that is not declared to reach a host is refused for one', async () => {
  const { RemoteManager } = await import('@mempengy/core/remote/manager');
  const manager = new RemoteManager(
    { list: () => [] } as never,
    () => {},
    () => {}
  );
  for (const channel of ['places:list', 'settings:setKey', 'providers:addCustom', 'windows:close', 'made:up']) {
    await assert.rejects(manager.invokeScoped('cloud', channel, []), /unavailable for a remote cloud/, channel);
  }
});

test('results a channel declares come back with every ID scoped', async () => {
  const { coreRouting } = await import('@mempengy/shared/ipc/routing');
  const thread = { id: 'raw-thread', workspaceId: 'raw-workspace', projectId: 'raw-project', parentId: 'raw-parent' };
  const tree = {
    workspaces: [{ id: 'raw-workspace' }],
    projects: [{ id: 'raw-project', workspaceId: 'raw-workspace' }],
    createdId: 'raw-workspace'
  };
  const attachment = { id: 'raw-attachment', name: 'a', kind: 'text', mime: 'text/plain', size: 1 };
  const hit = { threadId: 'raw-thread' };
  const fileHit = { threadId: 'raw-thread', projectId: 'raw-project' };
  const samples: Record<string, unknown> = {
    'workspaces:list': tree,
    'workspaces:rename': tree,
    'workspaces:delete': tree,
    'workspaces:create': tree,
    'projects:create': tree,
    'projects:update': tree,
    'projects:delete': tree,
    'threads:list': [thread],
    'threads:titles': [thread],
    'threads:page': { rows: [thread], more: false },
    'threads:create': thread,
    'threads:fork': thread,
    'threads:createSideChat': thread,
    'sideChats:list': [{ thread }],
    'chat:attach': [{ threadId: 'raw-thread', status: 'idle' }],
    'jobs:list': [{ id: 'raw-job', threadId: 'raw-thread' }],
    'threads:search': [hit],
    'artifacts:search': [hit],
    'files:search': [fileHit],
    'attachments:add': attachment,
    'threads:load': [{ kind: 'user', text: 'raw-attachment', attachments: [attachment] }],
    'threads:rewind': { text: 'raw-attachment', attachments: [attachment] },
    'chat:snapshot': { seq: 1, state: { seq: 1, status: 'idle', blocks: [{ id: 1, kind: 'user', text: 'raw-attachment', attachments: [attachment] }] } }
  };
  const declared = Object.entries(coreRouting)
    .filter(([, routing]) => routing.result)
    .map(([channel]) => channel);
  assert.deepEqual(declared.sort(), Object.keys(samples).sort(), 'a channel that scopes its result needs a sample here');
  for (const channel of declared) {
    const scoped = JSON.stringify(remoteResult('cloud', channel, samples[channel]));
    // Text a person wrote may repeat an ID; the identifiers themselves may not appear bare.
    assert.doesNotMatch(scoped.replaceAll('"text":"raw-attachment"', ''), /"raw-[a-z]+"/, channel);
  }
});

test('a cloud call reports what it changed to its caller instead of telling every window', async (context) => {
  const { RemoteManager } = await import('@mempengy/core/remote/manager');
  const events: string[] = [];
  const manager = new RemoteManager(
    { list: () => [] } as never,
    (_placeId, channel) => events.push(channel),
    () => {}
  );
  context.mock.method(manager, 'invoke', async () => undefined);
  const changes: string[] = [];
  await manager.invokeScoped('cloud', 'threads:delete', [encodePlaceId({ placeId: 'cloud', id: 'chat' })], (change) => changes.push(change));
  await manager.invokeScoped('cloud', 'settings:update', [{}], (change) => changes.push(change));
  await manager.invokeScoped('cloud', 'threads:list', [], (change) => changes.push(change));
  assert.deepEqual(changes, ['library', 'settings']);
  assert.deepEqual(events, []);
});

test('every event says whether a window hears it from a cloud, and scoping leaves other events alone', async () => {
  const { eventRouting } = await import('@mempengy/shared/ipc/event-routing');
  assert.deepEqual(
    Object.entries(eventRouting)
      .filter(([, routing]) => routing.relayFromCloud)
      .map(([channel]) => channel)
      .sort(),
    [
      'artifact:saved',
      'chat:delta',
      'contrib:event',
      'gitHosting:authFlow',
      'gitHosting:changed',
      'jobs:event',
      'library:changed',
      'mcp:waiting',
      'plugins:marketplacesAdded',
      'settings:changed'
    ]
  );
  assert.equal(scopeRemoteEvent('cloud', 'library:changed', null), null);
  const waiting = scopeRemoteEvent('cloud', 'mcp:waiting', { threadId: 'thread', name: 'n', waiting: true }) as { threadId: string };
  assert.equal(waiting.threadId, encodePlaceId({ placeId: 'cloud', id: 'thread' }));
});

test('only providers that say so can have their key shared with a cloud', async () => {
  const { AnthropicProvider } = await import('@mempengy/core/agent/providers/anthropic');
  const { OllamaProvider } = await import('@mempengy/core/agent/providers/ollama');
  assert.equal(new AnthropicProvider().meta.isShareable, true);
  assert.equal(new OllamaProvider().meta.isShareable, false);
});
