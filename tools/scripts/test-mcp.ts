import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpManager, parseMcpConfig, splitCommand } from '@mempengy/core/agent/mcp/mcp';
import { interruptFor } from '@mempengy/core/agent/permissions';

let bad = 0;
const ok = (isPassing: boolean, label: string) => {
  console.log((isPassing ? 'ok   ' : 'FAIL ') + label);

  return isPassing || bad++;
};

const cfg = parseMcpConfig(
  '{"mcpServers":{"fs":{"command":"npx","args":["x"]},"web":{"url":"https://a.b/mcp"},"bad name":{"command":"x"},"nope":{"url":"file:///x"}}}'
);
ok(Object.keys(cfg).join() === 'fs,web', 'parses commands and urls, drops invalid');
ok(Object.keys(parseMcpConfig('not json')).length === 0, 'bad json -> no servers');
ok(Object.keys(interruptFor('ask', { external: ['a__t'] })).includes('a__t'), 'ask: mcp tool waits');
ok(Object.keys(interruptFor('edits', { external: ['a__t'] })).includes('a__t'), 'edits: mcp tool waits');
ok(!Object.keys(interruptFor('auto', { external: ['a__t'] })).includes('a__t'), 'auto: mcp tool does not wait');

// No MCP server package is installed, so speak the protocol by hand: a tiny stdio server written inline.
const dir = mkdtempSync(join(tmpdir(), 'mcp-'));
const srv = join(dir, 'srv.mjs');
writeFileSync(
  srv,
  `
import { createInterface } from 'node:readline'
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
createInterface({ input: process.stdin }).on('line', (l) => {
  const r = JSON.parse(l)
  if (r.id === undefined) return
  if (r.method === 'initialize') send({ id: r.id, result: { protocolVersion: r.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 't', version: '1' } } })
  else if (r.method === 'tools/list') send({ id: r.id, result: { tools: [{ name: 'echo', description: 'echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } })
  else if (r.method === 'tools/call') send({ id: r.id, result: { content: [{ type: 'text', text: 'echo:' + r.params.arguments.text }] } })
  else send({ id: r.id, result: {} })
})
`
);
const configPath = join(dir, 'mcp.json');
writeFileSync(configPath, JSON.stringify({ mcpServers: { good: { command: 'node', args: [srv] }, broken: { command: 'definitely-not-a-command' } } }));
const manager = new McpManager(configPath);
const tools = await manager.tools();
console.log(manager.status);
ok(manager.status.find((entry) => entry.server === 'broken')?.ok === false, 'broken server reported, not fatal');
const echo = tools.find((tool) => tool.name === 'good_echo');
ok(!!echo, 'tool is prefixed with server name');
if (echo) {
  ok(String(JSON.stringify(await echo.invoke({ text: 'hi' }))).includes('echo:hi'), 'tool call round-trips');
}

await manager.close();

// Editing through the manager (what the settings screen calls)
const f2 = join(dir, 'mcp2.json');
const m2 = new McpManager(f2);
const emptyList = await m2.list();
ok(emptyList.length === 0, 'no file -> empty list');
const after = await m2.save('good', { target: `node "${srv}"`, secrets: [{ name: 'TOKEN', value: 'shh' }] });
ok(after.length === 1 && after[0].ok === true && after[0].tools[0] === 'good_echo', 'add connects and lists tools');
ok(JSON.stringify(after).indexOf('shh') < 0 && after[0].secretNames[0] === 'TOKEN', 'secret values never reach the interface');
ok((await m2.save('good', { target: 'x', secrets: [] }).catch(() => 'dup')) === 'dup', 'duplicate name refused');
ok((await m2.save('bad name!', { target: 'x', secrets: [] }).catch(() => 'bad')) === 'bad', 'bad name refused');
ok(splitCommand('npx -y "a b" c').join('|') === 'npx|-y|a b|c', 'splits quoted arguments');
const afterRemove = await m2.remove('good');
ok(afterRemove.length === 0, 'remove');
await m2.close();
process.exit(bad ? 1 : 0);
