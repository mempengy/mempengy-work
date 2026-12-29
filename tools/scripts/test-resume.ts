import { createDatabaseData } from '@mempengy/core/data/database';
import { migrateDatabase, wrapTestDb } from '../../tests/support/db-fixture';
// Run: npx tsx tools/scripts/test-resume.ts  — interrupt, "restart the app", then resume from SQLite.
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AgentService } from '@mempengy/core/agent/service';
import type { AgentEvent } from '@mempengy/shared/events';
import { addChats, saverOn } from '../../tests/support/stores';

class Scripted extends BaseChatModel {
  i = 0;
  constructor(private script: AIMessage[]) {
    super({});
  }

  _llmType() {
    return 's';
  }

  bindTools() {
    return this;
  }

  async _generate(): Promise<ChatResult> {
    const message = this.script[Math.min(this.i++, this.script.length - 1)];

    return { generations: [{ message, text: '' }] };
  }

  async *_streamResponseChunks(): AsyncGenerator<ChatGenerationChunk> {
    const message = this.script[Math.min(this.i++, this.script.length - 1)];
    yield new ChatGenerationChunk({
      text: String(message.content),
      message: new AIMessageChunk({
        content: message.content as string,
        tool_call_chunks: (message.tool_calls ?? []).map((call, i) => ({
          name: call.name,
          args: JSON.stringify(call.args),
          id: call.id,
          index: i,
          type: 'tool_call_chunk' as const
        }))
      })
    });
  }
}

const dir = mkdtempSync(join(tmpdir(), 'pengy-r-'));
const ws = join(dir, 'ws');
const fsModule = await import('node:fs');
fsModule.mkdirSync(ws);
const dbPath = join(dir, 'p.db');
const script = [
  new AIMessage({ content: 'Running. ', tool_calls: [{ id: 'c1', name: 'write_file', args: { file_path: '/out.txt', content: 'persisted' } }] }),
  new AIMessage({ content: 'All done.' })
];
const options = { threadId: 'T', workspace: ws, model: 'x', permission: 'ask' as const };
const log: AgentEvent[] = [];

// "Session 1": run until the approval interrupt, then drop everything.
let db = new DatabaseSync(dbPath);
migrateDatabase(db);
await addChats(wrapTestDb(db), 'T');
let svc = new AgentService({ resolveModel: () => new Scripted(script), checkpointer: saverOn(wrapTestDb(db)) });
await svc.send(options, 'go', (e) => log.push(e));
console.log('session1 events:', log.map((e) => e.type).join(','));
console.log(
  log.at(-1)?.type === 'run_end' && (log.at(-1) as Extract<AgentEvent, { type: 'run_end' }>).reason === 'interrupted'
    ? 'PASS interrupted'
    : 'FAIL not interrupted'
);
db.close();

// "Session 2": brand-new process state — new db handle, new saver, new service, fresh model (script index 1).
db = new DatabaseSync(dbPath);
migrateDatabase(db);
const m2 = new Scripted(script);
m2.i = 1;
svc = new AgentService({ resolveModel: () => m2, checkpointer: saverOn(wrapTestDb(db)) });
const log2: AgentEvent[] = [];
await svc.resume(options, [{ type: 'approve' }], (e) => log2.push(e));
console.log('session2 events:', log2.map((e) => e.type).join(','));
console.log(
  existsSync(join(ws, 'out.txt')) && readFileSync(join(ws, 'out.txt'), 'utf8').trim() === 'persisted'
    ? 'PASS file written after restart'
    : 'FAIL file not written'
);
console.log(log2.some((e) => e.type === 'token' && e.text.includes('All done')) ? 'PASS final answer streamed' : 'FAIL no final answer');
await createDatabaseData(wrapTestDb(db)).threads.delete('T');
console.log(
  (db.prepare('select count(*) n from lg_checkpoints').get() as { n: number }).n === 0 ? 'PASS deleting the chat clears checkpoints' : 'FAIL checkpoints remain'
);
