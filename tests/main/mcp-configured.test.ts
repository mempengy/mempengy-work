import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpManager } from '@mempengy/core/agent/mcp/mcp';

test('the configured connectors are listed without connecting to them', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'pengy-mcp-')), 'mcp.json');
  writeFileSync(file, JSON.stringify({ mcpServers: { docs: { command: 'no-such-program' } } }));
  const mcp = new McpManager(file);

  const [docs] = mcp.configured();

  assert.equal(docs.name, 'docs');
  assert.equal(docs.ok, undefined);
  assert.deepEqual(mcp.status, []);
});
