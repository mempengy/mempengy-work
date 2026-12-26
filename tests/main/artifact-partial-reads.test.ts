// What keeps experts from sending whole documents over and over: several edits in one call, reading a part, and not repeating a text
// that is still in view.
import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence/sqlite-dialect';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk, HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import type { StructuredToolInterface } from '@langchain/core/tools';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';
import { CommentStore } from '../../src/main/comments';
import { AgentService } from '../../src/main/agent/service';
import { artifactTools } from '../../src/main/agent/tools/artifact-tools';
import { KEEP_RECENT } from '../../src/main/agent/clear-results';
import { withoutRepeatedText } from '../../src/main/agent/read-dedup';
import type { AgentEvent } from '../../src/shared/events';

const LONG = 'Prices rise in spring. '.repeat(40).trim();
const BRIEF = `# Brief\n\nIntro.\n\n## Pricing\n\n${LONG}\n\n### Tiers\n\nThree tiers.\n\n## Risks\n\nChurn.\n\n## Later\n\n[[pending: next steps]]\n`;

async function setup() {
  const db = new DatabaseSync(':memory:');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(wrapSqliteDatabase(db));
  const tools = artifactTools(store, new CommentStore(wrapSqliteDatabase(db))) as unknown as StructuredToolInterface[];
  const document = (await store.create('t1', 'Brief', BRIEF));
  const call = async (name: string, args: object) =>
    String(await tools.find((candidate) => candidate.name === name)!.invoke(args, { configurable: { thread_id: 't1' } }));

  return { store, tools, document, call, text: async () => (await store.get('t1', document.id))!.markdown };
}

test('one artifact_block call makes several changes, in order, as one new version', async () => {
  const { store, document, call, text } = await setup();
  const block = async (words: string) => (await store.listBlocks('t1', document.id)).find((candidate) => candidate.text === words)!.id;
  const operations = [
    { op: 'replace', block_id: await block('Churn.'), old_text: 'Churn.', new_text: 'Churn and price.' },
    { op: 'replace', block_id: await block('Churn.'), old_text: 'and price', new_text: 'and cost' },
    { op: 'delete', block_id: await block('Three tiers.') }
  ];
  assert.match(await call('artifact_block', { base_revision: 1, operations }), /^Changed 3 blocks of artifact #1 \(version 2/);
  assert.match(await text(), /Churn and cost\./);
  assert.doesNotMatch(await text(), /Three tiers/);
  assert.equal((await store.get('t1', document.id))!.version, 2);
});

test('when one operation fails none are made, and the message names it', async () => {
  const { store, document, call, text } = await setup();
  const churn = (await store.listBlocks('t1', document.id)).find((candidate) => candidate.text === 'Churn.')!.id;
  const operations = [
    { op: 'replace', block_id: churn, old_text: 'Churn.', new_text: 'Price.' },
    { op: 'replace', block_id: churn, old_text: 'Churn.', new_text: 'Cost.' }
  ];
  assert.match(await call('artifact_block', { base_revision: 1, operations }), new RegExp(`^Error: old_text was not found in block ${churn}`));
  assert.equal(await text(), BRIEF);
  assert.equal((await store.get('t1', document.id))!.version, 1);
});

test('artifact_edit refuses a document and points to artifact_block', async () => {
  const { call } = await setup();
  assert.match(await call('artifact_edit', { edits: [{ old_text: 'Churn.', new_text: 'Price.' }] }), /is a document: change it with artifact_block/);
  assert.match(await call('artifact_edit', {}), /^Error: Give edits/);
});

test('artifact_read gives the outline or only the named sections', async () => {
  const { call } = await setup();
  const outline = await call('artifact_read', { outline: true });
  assert.match(outline, /^# artifact #1 "Brief" \(version 1, revision 1/);
  assert.match(outline, /\n### Tiers \(12 characters\)\n## Risks \(6 characters\)\n## Later \(pending\)$/);
  assert.doesNotMatch(outline, /Prices rise/);

  const sections = await call('artifact_read', { sections: ['Risks', 'pricing'] });
  assert.match(
    sections,
    /\n\n\[[^\]]+\] ## Risks\n\n\[[^\]]+\] Churn\.\n\n\[[^\]]+\] ## Pricing\n\n\[[^\]]+\] Prices rise[\s\S]*\[[^\]]+\] ### Tiers\n\n\[[^\]]+\] Three tiers\.$/
  );
  assert.doesNotMatch(sections, /Intro\.|Later/);
  assert.match(await call('artifact_read', { sections: ['Nope'] }), /^Error: There is no heading "Nope"\. Headings: "Brief", "Pricing"/);
});

test('a heading used twice gives both sections, and a canvas has none', async () => {
  const { store, call } = await setup();
  const twice = (await store.create('t1', 'Twice', '# Twice\n\n## Notes\n\nOne.\n\n## Notes\n\nTwo.\n'));
  assert.match(
    await call('artifact_read', { artifact_id: twice.id, sections: ['Notes'] }),
    /\] ## Notes\n\n\[[^\]]+\] One\.\n\n\[[^\]]+\] ## Notes\n\n\[[^\]]+\] Two\.$/
  );
  const canvas = (await store.create('t1', 'Page', '<p>Hi</p>', { kind: 'html' }));
  assert.match(await call('artifact_read', { artifact_id: canvas.id, outline: true }), /^Error: .*has no sections/);
});

const read = (id: string, content: string) => new ToolMessage({ content, tool_call_id: id, name: 'artifact_read' });
const asking = (...ids: string[]) => new AIMessage({ content: '', tool_calls: ids.map((id) => ({ id, name: 'artifact_read', args: {} })) });
const page = (body: string, { id = 1, version = 1 } = {}) => `# artifact #${id} "Brief" (version ${version})\n\n${body}`;
const again = (messages: BaseMessage[], content: string, state = {}) =>
  String(withoutRepeatedText(read('now', content), { messages: [...messages, asking('now')] as never, ...state }).content);

test('a text still in view is not repeated, but its current first line is', async () => {
  const messages = [new HumanMessage('go'), asking('r1'), read('r1', page(LONG))];
  const repeated = again(messages, page(LONG, { version: 2 }));
  assert.match(repeated, /^# artifact #1 "Brief" \(version 2\)\n\n\[This text has not changed/);
  assert.ok(!repeated.includes(LONG));
});

test('a changed text, another artifact, a short text and a first read are given whole', async () => {
  const messages = [new HumanMessage('go'), asking('r1'), read('r1', page(LONG))];
  const changed = page(`${LONG} More.`);
  assert.equal(again(messages, changed), changed);
  const other = page(LONG, { id: 2 });
  assert.equal(again(messages, other), other);
  assert.equal(again([asking('r1'), read('r1', page('Short.'))], page('Short.')), page('Short.'));
  assert.equal(again([], page(LONG)), page(LONG));
});

test('a text that is out of view is given again: cleared, summarized away, or only noted as unchanged', async () => {
  const messages = [new HumanMessage('go'), asking('r1'), read('r1', page(LONG))];
  const later = Array.from({ length: KEEP_RECENT }, (_, i) => new ToolMessage({ content: 'ok', tool_call_id: `x${i}`, name: 'web_search' }));
  assert.equal(again([...messages, ...later], page(LONG)), page(LONG));
  assert.equal(again(messages, page(LONG), { _summarizationEvent: { cutoffIndex: 3 } }), page(LONG));
  const note = read('r2', again(messages, page(LONG)));
  assert.equal(again([note], page(LONG)), page(LONG));
});

/** Reads the document on every turn, then answers. A summary, when asked for one, is a fixed text. */
class ReadsEachTurn extends BaseChatModel {
  _llmType() {
    return 'reads-each-turn';
  }

  bindTools() {
    return this as never;
  }

  async _generate(): Promise<never> {
    throw new Error('streams only');
  }

  async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    const isTurnStart = messages.at(-1)?.text === 'go';
    const message = isTurnStart
      ? new AIMessageChunk({ content: '', tool_call_chunks: [{ id: `read-${messages.length}-${Math.random()}`, name: 'artifact_read', args: '{}', index: 0 }] })
      : new AIMessageChunk({ content: 'Summary or answer.' });
    yield new ChatGenerationChunk({ text: message.text, message });
  }
}

test('in a running chat the second read is short, and after the chat is summarized the text comes back', async () => {
  const { tools } = await setup();
  const service = new AgentService({ resolveModel: () => new ReadsEachTurn({}) as never, tools: () => tools as never });
  const options = { threadId: 't1', workspace: mkdtempSync(join(tmpdir(), 'reads-')), model: 'x', permission: 'auto', mode: 'work' } as const;
  const turn = async () => {
    const events: AgentEvent[] = [];
    await service.send(options, 'go', (event) => events.push(event));

    return events.flatMap((event) => (event.type === 'tool_end' ? [event.output.includes(LONG)] : []));
  };

  assert.deepEqual(await turn(), [true]);
  assert.deepEqual(await turn(), [false]);
  const compacted: AgentEvent[] = [];
  await service.compact(options, (event) => compacted.push(event));
  assert.ok(compacted.some((event) => event.type === 'compacted'));
  assert.deepEqual(await turn(), [true]);
});
