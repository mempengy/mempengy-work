import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { LocalBlobStore } from '../../src/main/persistence';
import { createNodePlatform } from '../../src/main/platform';
import { bootCore } from '../../src/main/server/boot-core';
import { startHttpServer } from '../../src/main/server/http-server';
import type { EventFrame, RpcResponse } from '../../src/shared/transport';

describe('Full headless mempengy-server E2E', () => {
  it('boots real Mempengy Work core in plain Node.js and executes real RPC channels with live WS events', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-server-e2e-'));
    const token = 'e2e-secret-token';
    const blobs = new LocalBlobStore(join(dir, 'blobs'));
    const { platform, events } = createNodePlatform({ appVersion: '0.1.0' });
    const core = await bootCore({ dataDir: dir, platform, events });
    const running = await startHttpServer(
      {
        token,
        handlers: core.handlers,
        events,
        blobs,
        host: { name: 'E2E Server', mode: 'server', auth: 'token', version: '0.1.0', capabilities: core.capabilities }
      },
      0,
      '127.0.0.1'
    );

    const headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'x-pengy-client-id': 'caller-1'
    };

    const call = async <Result = unknown>(channel: string, args: unknown[] = []): Promise<Result> => {
      const response = await fetch(`${running.url}/api/rpc`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ channel, args })
      });
      const body = (await response.json()) as RpcResponse;
      assert.equal(body.ok, true, `RPC ${channel} failed: ${body.ok ? '' : body.error}`);

      return body.result as Result;
    };

    try {
      assert.ok(Object.keys(core.handlers).length > 50, 'expected full set of real IPC handlers');

      // Connect a second client over WebSocket to verify live cross-client events.
      const wsUrl = `${running.url.replace(/^http:/, 'ws:')}/api/events?token=${token}&clientId=observer-2`;
      const receivedEvents: EventFrame[] = [];
      const ws = new WebSocket(wsUrl);
      await new Promise<void>((resolveOpen, rejectOpen) => {
        ws.once('open', () => resolveOpen());
        ws.once('error', rejectOpen);
      });
      ws.on('message', (raw) => receivedEvents.push(JSON.parse(String(raw)) as EventFrame));

      try {
        // Real settings:get
        const settings = await call<{ activeModel: string | null }>('settings:get');
        assert.equal(typeof settings, 'object');

        // Real workspaces:create -> projects:create -> threads:create
        const treeAfterWs = await call<{ workspaces: { id: string; name: string }[] }>('workspaces:create', ['Cloud Work']);
        const workspace = treeAfterWs.workspaces.find((w) => w.name === 'Cloud Work');
        assert.ok(workspace);

        const treeAfterProj = await call<{ projects: { id: string; name: string; workspaceId: string }[] }>('projects:create', [
          workspace.id,
          'Launch Brief',
          '',
          null,
          'work'
        ]);
        const project = treeAfterProj.projects.find((p) => p.name === 'Launch Brief');
        assert.ok(project);

        const thread = await call<{ id: string; title: string }>('threads:create', ['work', null, project.id]);
        assert.ok(thread.id);

        // Real artifacts:new -> artifacts:save -> artifacts:get
        const summary = await call<{ id: number; kind: string }>('artifacts:new', [thread.id, 'doc']);
        assert.equal(summary.kind, 'doc');

        await call('artifacts:saveBlocks', [thread.id, summary.id, [{ kind: 'insert', after: null, text: '# Stage 0 Complete', tight: false }]]);
        const doc = await call<{ markdown: string }>('artifacts:get', [thread.id, summary.id]);
        assert.match(doc.markdown, /Stage 0 Complete/);

        // Wait briefly for WS event fan-out and assert library:changed arrived at observer-2.
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
        assert.ok(
          receivedEvents.some((event) => event.channel === 'library:changed'),
          `expected library:changed event, got ${JSON.stringify(receivedEvents)}`
        );
      } finally {
        ws.close();
      }
    } finally {
      await running.close();
      await core.shutdown();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
