import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpManager } from '@mempengy/core/agent/mcp/mcp';

test('a reload closes the connections it found, and leaves those opened meanwhile', async () => {
  const mcp = new McpManager(join(mkdtempSync(join(tmpdir(), 'pengy-mcp-')), 'mcp.json'));
  const closed: string[] = [];
  const client = (name: string) => ({
    close: async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      closed.push(name);
    }
  });
  const inside = mcp as unknown as { clients?: { close(): Promise<void> }[] };
  inside.clients = [client('old')];
  const reloading = mcp.reload();
  inside.clients = [client('new')];
  await reloading;
  assert.deepEqual(closed, ['old']);
  await mcp.close();
  assert.deepEqual(closed, ['old', 'new']);
});
