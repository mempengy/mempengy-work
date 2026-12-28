import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootCore } from '@mempengy/server/boot-core';
import { carryingLend } from '@mempengy/server/turn-keys';
import { createNodePlatform } from '@mempengy/core/platform';
import { runAsOwner } from '@mempengy/core/ownership';

const MODEL = 'desktop-openai:gpt-5';

interface ChatSnapshot {
  state: { status: string; blocks: unknown[] };
}

/** Waits for the chat's run to start and end, so nothing of it is left when the server closes. */
async function snapshotAtRest(readSnapshot: () => Promise<ChatSnapshot>): Promise<ChatSnapshot> {
  for (let attempt = 0; attempt < 400; attempt++) {
    const snapshot = await readSnapshot();
    if (snapshot.state.blocks.length > 0 && snapshot.state.status !== 'running') {
      return snapshot;
    }

    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error('The run did not end');
}

it('a message from a Hub user runs on the model and key they lent, as it does for the local user', async () => {
  const sentKeys: string[] = [];
  // Before the server starts, which keeps the `fetch` it finds. The provider refuses, so each run ends after its request.
  mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin === 'https://api.openai.com') {
      sentKeys.push(request.headers.get('authorization') ?? '');
    }

    return Response.json({ error: { message: 'refused' } }, { status: 401 });
  });
  const dir = mkdtempSync(join(tmpdir(), 'pengy-byok-hub-'));
  const { platform, events } = createNodePlatform({ appVersion: 'test' });
  const core = await bootCore({ dataDir: dir, platform, events, allowByok: true });
  try {
    for (const ownerId of ['local', 'hub:alice', 'hub:bob']) {
      await runAsOwner(ownerId, async () => {
        sentKeys.length = 0;
        const lend = { providerId: 'openai', key: `key-of-${ownerId}`, kind: 'apiKey' as const, model: MODEL };
        const thread = (await core.handlers['threads:create']('client')) as { id: string };
        const outcome = await carryingLend(lend, () => core.handlers['chat:submit']('client', thread.id, 'hello', []));
        assert.equal(outcome, 'sent', `${ownerId}: the message is taken`);

        const snapshot = await snapshotAtRest(async () => (await core.handlers['chat:snapshot']('client', thread.id)) as ChatSnapshot);
        assert.doesNotMatch(JSON.stringify(snapshot), /No model yet/);
        assert.ok(sentKeys.length > 0, `${ownerId}: the provider is asked`);
        assert.deepEqual([...new Set(sentKeys)], [`Bearer key-of-${ownerId}`], `${ownerId}: with their own key only`);
      });
    }
  } finally {
    await core.shutdown();
    mock.restoreAll();
    rmSync(dir, { recursive: true, force: true });
  }
});
