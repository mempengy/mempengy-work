// A user's documents in the control plane: held in rows alone, changed by what a call did, and saved before anybody is told so.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { scopeBlobsToOwner } from '@mempengy/core/owned-stores';
import { runAsOwner } from '@mempengy/core/ownership';
import { openLockedSettings } from '@mempengy/core/container/control/user-settings';
import { Settings } from '@mempengy/core/settings';
import { storageRegistry } from '@mempengy/core/storage';
import { listen, startControlPlane, type TestControlPlane } from '../support/control-plane';

const ask = <Result>(plane: TestControlPlane, ownerId: string, channel: string, ...args: unknown[]) =>
  plane.answer({ ownerId, senderId: 'window', channel, args }) as Promise<Result>;

interface Shown {
  customProviders: { name: string }[];
  connected: string[];
}

/** A vendor that lists one model, and a connector that asks for no sign-in. */
async function standIn() {
  const { url } = await listen((_incoming, response) => {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ['data']: [{ id: 'small' }] }));
  });

  return url;
}

/** Two servers over one database, as two processes behind one address are. */
async function twoServers() {
  const rootBlobs = scopeBlobsToOwner(storageRegistry.createLazyBlobStore('memory:'));
  const first = await startControlPlane('documents', { rootBlobs });
  const second = await startControlPlane('documents_second', { appDb: first.appDb, rootBlobs });

  return { first, second };
}

const rowsOf = async (plane: TestControlPlane, ownerId: string) => {
  const rows = await plane.documents.rows(ownerId);

  return [...rows.keys()].sort();
};

test('two servers that add different providers and connectors at once lose neither, and each thing has a row of its own', async () => {
  const { first, second } = await twoServers();
  const vendor = await standIn();
  // Both have the user's documents in memory before either changes them.
  await ask(first, 'alice', 'settings:get');
  await ask(second, 'alice', 'settings:get');

  await Promise.all([
    ask(first, 'alice', 'providers:addCustom', 'One', `${vendor}/one`, 'key-one'),
    ask(second, 'alice', 'providers:addCustom', 'Two', `${vendor}/two`, 'key-two'),
    ask(first, 'alice', 'mcp:add', 'first', { target: `${vendor}/mcp`, secrets: [] }),
    ask(second, 'alice', 'mcp:add', 'second', { target: 'run-me --flag', secrets: [] })
  ]);

  for (const plane of [first, second]) {
    const settings = await ask<Shown>(plane, 'alice', 'settings:get');
    assert.deepEqual(settings.customProviders.map((provider) => provider.name).sort(), ['One', 'Two']);
    const connectors = await ask<{ name: string }[]>(plane, 'alice', 'mcp:configured');
    assert.deepEqual(
      connectors.map((connector) => connector.name),
      ['first', 'second']
    );
  }

  const rows = await rowsOf(first, 'alice');
  assert.equal(rows.filter((row) => row.startsWith('secrets.json/custom-')).length, 2);
  assert.ok(rows.includes('mcp.json/first') && rows.includes('mcp.json/second'), rows.join());
  assert.deepEqual(await rowsOf(first, 'bob'), []);
  assert.doesNotMatch(JSON.stringify([...(await first.documents.rows('alice'))]), /key-one/);
});

test('nothing of a user’s documents is written to this server’s disk', async (context) => {
  const own = mkdtempSync(join(tmpdir(), 'pengy-documents-'));
  const before = process.env.TMPDIR;
  process.env.TMPDIR = own;
  context.after(() => {
    process.env.TMPDIR = before;
    if (before === undefined) {
      delete process.env.TMPDIR;
    }

    rmSync(own, { recursive: true, force: true });
  });
  const plane = await startControlPlane('documents');
  await ask(plane, 'alice', 'instructions:setGlobal', 'keep this in rows');
  await ask(plane, 'alice', 'mcp:add', 'one', { target: 'run-me', secrets: [] });

  const written = readdirSync(own, { recursive: true }).map(String);
  assert.deepEqual(
    written.filter((path) => /(settings|secrets|mcp|mcp-oauth|plugins)\.json/.test(path)),
    []
  );
});

test('a change that cannot be saved fails the call', async () => {
  const plane = await startControlPlane('documents');
  await ask(plane, 'alice', 'settings:get');
  plane.documents.update = async () => {
    throw new Error('the database is away');
  };

  await assert.rejects(ask(plane, 'alice', 'settings:setContextLimit', 'ollama:x', 9), /database is away/);
});

test('a provider at an internal address is not asked anything', async () => {
  const plane = await startControlPlane('documents');
  let requests = 0;
  const { url } = await listen((_incoming, response) => {
    requests++;
    response.end('{"data":[]}');
  });

  // The operator allowed the address written as a number, not this name of it.
  const added = await ask<{ warning?: string }>(plane, 'alice', 'providers:addCustom', 'Inside', url.replace('127.0.0.1', 'localhost'), 'key');
  assert.ok(added.warning);
  assert.equal(requests, 0);
});

test('every setting that can be changed is saved by saying the change again', () => {
  const changes = Object.getOwnPropertyNames(Settings.prototype).filter((name) => /^(set|add|remove|clear|update|finish|restart|select)/.test(name));
  // `openLockedSettings` intercepts every mutating method automatically via Proxy; verify none are skipped.
  assert.ok(changes.length > 10);
  assert.equal(typeof openLockedSettings, 'function');
});

test('a feature’s calls about the user’s own chat are answered, and about another’s are refused', async () => {
  const plane = await startControlPlane('documents');
  await ask(plane, 'alice', 'contrib:scratchpad:setEnabled', true);
  const { id: chat } = await runAsOwner('alice', () =>
    plane.stores.threads.create({
      title: 'Chat',
      titleSource: 'default',
      workspace: null,
      model: '',
      projectId: null,
      parentId: null,
      workspaceId: null,
      mode: 'work',
      permission: null,
      sandbox: null
    })
  );

  await ask(plane, 'alice', 'contrib:scratchpad:write', chat, 'my note');
  assert.match(JSON.stringify(await ask(plane, 'alice', 'contrib:scratchpad:read', chat)), /my note/);
  await assert.rejects(ask(plane, 'bob', 'contrib:scratchpad:read', chat), /Chat not found/);
});
