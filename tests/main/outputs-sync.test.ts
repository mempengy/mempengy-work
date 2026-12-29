// Files a chat leaves in its outputs folder on a temporary computer: finding them, keeping them as artifacts, and telling the model what failed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { AgentService } from '@mempengy/core/agent/service';
import { artifactTools } from '@mempengy/core/agent/tools/artifact-tools';
import { publishedPathOf } from '@mempengy/core/agent/tools/artifact-publish-tool';
import type { ArtifactStore } from '@mempengy/core/artifacts';
import {
  formatOf,
  freshComputerCommand,
  freshComputerNote,
  outputsCommand,
  outputsInstructions,
  outputsProblemsNote,
  parseOutputs,
  publishOutputs,
  textOfFile,
  titleOf,
  type OutputFile,
  type OutputsPublisher
} from '@mempengy/core/outputs-sync';
import { createTestDb, migrateDatabase, wrapTestDb } from '../support/db-fixture';
import { artifactsOn } from '../support/stores';

async function setup() {
  const db = createTestDb();
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();

  return artifactsOn(wrapTestDb(db));
}

const encode = (text: string) => new TextEncoder().encode(text);

describe('finding the files', () => {
  test('the command lists the files below outputs, and what it prints is read back', () => {
    const root = mkdtempSync(join(tmpdir(), 'outputs-'));
    mkdirSync(join(root, 'outputs/sub'), { recursive: true });
    mkdirSync(join(root, 'outputs/.hidden'), { recursive: true });
    writeFileSync(join(root, 'outputs/report.csv'), 'a,b\n1,2\n');
    writeFileSync(join(root, 'outputs/sub/chart.png'), Buffer.from([137, 80, 78, 71, 0]));
    writeFileSync(join(root, 'outputs/.hidden/secret.txt'), 'no');
    writeFileSync(join(root, 'outputs/.dotfile'), 'no');
    writeFileSync(join(root, 'elsewhere.txt'), 'not in outputs');
    symlinkSync('/etc/hostname', join(root, 'outputs/link.txt'));

    const printed = execFileSync('sh', ['-c', outputsCommand([root])], { encoding: 'utf8' });
    const files = parseOutputs(printed, [root]);

    assert.deepEqual(
      files.map((file) => [file.relativePath, file.size]),
      [
        ['report.csv', 8],
        ['sub/chart.png', 5]
      ],
      'a hidden file, a link and a file outside the folder are left out'
    );
  });

  test('a folder name with a quote cannot break out of the command, and a folder without outputs prints nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'outputs-'));
    const odd = join(root, `it's; echo hacked`);
    mkdirSync(join(odd, 'outputs'), { recursive: true });
    writeFileSync(join(odd, 'outputs/a.txt'), 'x');

    assert.equal(parseOutputs(execFileSync('sh', ['-c', outputsCommand([odd])], { encoding: 'utf8' }), [odd]).length, 1);
    assert.equal(execFileSync('sh', ['-c', outputsCommand([`${root}/none`])], { encoding: 'utf8' }), '');
  });

  test('lines that are not files, or are not below an outputs folder of the chat, are skipped', () => {
    const output = ['12 100 /w/outputs/a.txt', 'junk', '5 6 /other/outputs/b.txt', '3 4 /w/outputs/../etc/c.txt', '1 2 /w/outputs/.d/e.txt'].join('\n');

    assert.deepEqual(
      parseOutputs(output, ['/w']).map((file) => file.relativePath),
      ['a.txt']
    );
  });

  test('a file is named by its path, kept as its extension, and read as text only when it is', () => {
    assert.equal(titleOf('report.csv'), 'report');
    assert.equal(titleOf('q1/sales.v2.csv'), 'q1 › sales.v2');
    assert.equal(formatOf('a/B.CSV'), 'csv');
    assert.equal(formatOf('Makefile'), 'bin');
    assert.equal(formatOf('x.weird extension'), 'bin');
    assert.equal(textOfFile(encode('a,b')), 'a,b');
    assert.equal(textOfFile(new Uint8Array([137, 80, 0, 1])), '');
    assert.equal(textOfFile(encode('x'.repeat(200_000))).length, 50_000);
  });
});

describe('keeping the files', () => {
  function deps(store: ArtifactStore, files: Map<string, { bytes: Uint8Array; modifiedAt: number }>, seen = new Map<string, string>()) {
    const reads: string[] = [];

    return {
      reads,
      seen,
      deps: {
        seen,
        list: async (): Promise<OutputFile[]> =>
          [...files].map(([relativePath, file]) => ({
            path: `/w/outputs/${relativePath}`,
            relativePath,
            size: file.bytes.byteLength,
            modifiedAt: file.modifiedAt
          })),
        read: async (path: string) => {
          reads.push(path);

          return files.get(path.replace('/w/outputs/', ''))!.bytes;
        },
        store: async ({ title, format, bytes, markdown }: { title: string; format: string; bytes: Uint8Array; markdown: string }) => {
          await store.createFile('t1', title, { format, bytes, markdown });
        }
      }
    };
  }

  test('a new file is stored; the same file is not stored again; a changed file is a new version', async () => {
    const store = await setup();
    const files = new Map([['report.csv', { bytes: encode('a,b\n1,2'), modifiedAt: 10 }]]);
    const { deps: publishing, reads } = deps(store, files);

    const firstPass = await publishOutputs(publishing, ['/w']);
    assert.deepEqual(firstPass.published, ['report']);
    const [artifact] = await store.list('t1');
    assert.equal(artifact.format, 'csv');
    const stored = await store.get('t1', artifact.id);
    assert.equal(stored!.markdown, 'a,b\n1,2');
    assert.deepEqual([...(await store.getBytes('t1', artifact.id))!], [...encode('a,b\n1,2')]);

    assert.deepEqual(await publishOutputs(publishing, ['/w']), { published: [], problems: [] });
    assert.equal(reads.length, 1, 'an unchanged file is not even read');

    files.set('report.csv', { bytes: encode('a,b\n1,3'), modifiedAt: 20 });
    const changedPass = await publishOutputs(publishing, ['/w']);
    assert.deepEqual(changedPass.published, ['report']);
    const afterChange = await store.list('t1');
    assert.equal(afterChange.length, 1);
    const changed = await store.get('t1', artifact.id);
    assert.equal(changed!.version, 2);
  });

  test('a file that cannot be kept is reported once, and the others are still stored', async () => {
    const store = await setup();
    const files = new Map([
      ['empty.txt', { bytes: new Uint8Array(0), modifiedAt: 1 }],
      ['good.txt', { bytes: encode('fine'), modifiedAt: 1 }]
    ]);
    const { deps: publishing } = deps(store, files);

    const first = await publishOutputs(publishing, ['/w']);
    assert.deepEqual(first.published, ['good']);
    assert.equal(first.problems.length, 1);
    assert.match(first.problems[0], /^outputs\/empty\.txt: /);
    assert.deepEqual(await publishOutputs(publishing, ['/w']), { published: [], problems: [] }, 'not reported after every turn');
  });

  test('a file over the limit is refused without being read', async () => {
    const store = await setup();
    const { deps: publishing, reads } = deps(store, new Map());
    publishing.list = async () => [{ path: '/w/outputs/big.bin', relativePath: 'big.bin', size: 31 * 1024 * 1024, modifiedAt: 1 }];

    const result = await publishOutputs(publishing, ['/w']);
    assert.match(result.problems[0], /big\.bin: larger than 30 MB/);
    assert.equal(reads.length, 0);
  });

  test('the words for the model name the folder, and what could not be kept', () => {
    assert.match(outputsInstructions(), /`outputs` folder[\s\S]*\.git\/info\/exclude/);
    assert.match(outputsProblemsNote(['outputs/a.txt: empty']), /could not be stored[\s\S]*- outputs\/a\.txt: empty/);
  });
});

describe('publishing a file by hand', () => {
  const config = { configurable: { thread_id: 't1', workspace: '/w', folders: ['/extra'] } };

  test('a path is resolved inside the main folder or an added folder, and never outside', () => {
    assert.deepEqual(publishedPathOf(config, 'outputs/a.csv'), { absolute: '/w/outputs/a.csv', relative: 'a.csv' });
    assert.deepEqual(publishedPathOf(config, 'notes/b.txt'), { absolute: '/w/notes/b.txt', relative: 'notes/b.txt' });
    assert.deepEqual(publishedPathOf(config, '/extra/c.txt'), { absolute: '/extra/c.txt', relative: 'c.txt' });
    assert.throws(() => publishedPathOf(config, '../etc/passwd'), /outside/);
    assert.throws(() => publishedPathOf(config, 'a/../../x'), /outside/);
    assert.throws(() => publishedPathOf(config, '.'), /outside/);
  });

  test('the tool keeps the file, and the same path again is a new version', async () => {
    const store = await setup();
    let content = 'one';
    const tools = artifactTools(store, {} as never, { readComputerFile: async () => encode(content) });
    const publish = tools.find((candidate) => candidate.name === 'publish_file')!;

    assert.match(String(await publish.invoke({ path: 'out/data.json' }, config as never)), /Kept out\/data\.json as file #\d+ "out › data" \(version 1\)/);
    content = 'two';
    assert.match(String(await publish.invoke({ path: 'out/data.json' }, config as never)), /version 2/);
    const listed = await store.list('t1');
    assert.equal(listed.length, 1);
    assert.match(String(await publish.invoke({ path: '../x' }, config as never)), /outside the folders/);
    assert.equal(
      artifactTools(store, {} as never).some((candidate) => candidate.name === 'publish_file'),
      false,
      'offered only where a computer can be read'
    );
  });
});

class Scripted extends BaseChatModel {
  sent: BaseMessage[][] = [];
  _llmType() {
    return 'scripted';
  }

  bindTools() {
    return this;
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.sent.push(messages);

    return { generations: [{ message: new AIMessageChunk({ content: 'Done.' }), text: 'Done.' }] };
  }

  async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    this.sent.push(messages);
    yield new ChatGenerationChunk({ text: 'Done.', message: new AIMessageChunk({ content: 'Done.' }) });
  }
}

describe('a model about to finish', () => {
  async function run(publisher: OutputsPublisher | undefined, mode: 'work' | 'code' = 'work') {
    const model = new Scripted({});
    const service = new AgentService({ resolveModel: () => model, tools: () => [], outputs: () => publisher });
    const workspace = mkdtempSync(join(tmpdir(), 'outputs-run-'));
    await service.send({ threadId: 'T', workspace, model: 'x', permission: 'auto', mode }, 'make the report', () => undefined);

    return { model, workspace };
  }

  const text = (messages: BaseMessage[]) => messages.map((message) => JSON.stringify(message.content)).join('\n');

  test('has its outputs stored, with the instructions in the prompt, in a work chat and a code chat', async () => {
    for (const mode of ['work', 'code'] as const) {
      const asked: string[][] = [];
      const { model, workspace } = await run(
        {
          isFreshComputer: async () => false,
          publish: async (folders) => {
            asked.push(folders);

            return { published: ['report'], problems: [] };
          }
        },
        mode
      );

      assert.equal(model.sent.length, 1, 'nothing to say to the model when all was kept');
      assert.deepEqual(asked, [[workspace]]);
      assert.match(text(model.sent[0]), /`outputs` folder/);
    }
  });

  test('is told once about files that could not be kept, and the run still ends', async () => {
    let calls = 0;
    const { model } = await run({
      isFreshComputer: async () => false,
      publish: async () => {
        calls++;

        return { published: [], problems: ['outputs/a.txt: empty'] };
      }
    });

    assert.equal(model.sent.length, 2);
    assert.equal(calls, 2);
    assert.match(text(model.sent[1]), /could not be stored[\s\S]*outputs\/a\.txt: empty/);
  });

  test('is left alone where the computer keeps its files, and when the folder cannot be read', async () => {
    const kept = await run(undefined);
    assert.equal(kept.model.sent.length, 1);
    assert.doesNotMatch(text(kept.model.sent[0]), /`outputs` folder/);
    const broken = await run({
      isFreshComputer: async () => false,
      publish: async () => {
        throw new Error('computer gone');
      }
    });
    assert.equal(broken.model.sent.length, 1);
  });
});

describe('a computer that was started again', () => {
  test('the first run for a chat on a start says fresh, the next ones say seen, and a hostile chat id stays a name', () => {
    const root = mkdtempSync(join(tmpdir(), 'fresh-'));
    const ask = (chatId: string) => execFileSync('sh', ['-c', freshComputerCommand(root, chatId)], { encoding: 'utf8' }).trim();

    assert.equal(ask('chat-1'), 'fresh');
    assert.equal(ask('chat-1'), 'seen');
    assert.equal(ask('chat-2'), 'fresh', 'each chat has its own mark');
    assert.equal(ask(`x'; touch ${root}/hacked; '`), 'fresh');
    assert.equal(existsSync(join(root, 'hacked')), false);
    assert.equal(existsSync(join(root, '.pengy/chats/chat1')), true);
  });

  test('the words name what is gone and, for code, the branch way back; for work, only what to redo', () => {
    assert.match(freshComputerNote(true), /started again[\s\S]*outputs folder[\s\S]*clone the repository again/);
    assert.match(freshComputerNote(false), /Make again what you still need/);
    assert.doesNotMatch(freshComputerNote(false), /clone/);
  });

  async function twoRuns(isFresh: () => Promise<boolean>) {
    const model = new Scripted({});
    const publisher: OutputsPublisher = { isFreshComputer: isFresh, publish: async () => ({ published: [], problems: [] }) };
    const service = new AgentService({ resolveModel: () => model, tools: () => [], outputs: () => publisher });
    const workspace = mkdtempSync(join(tmpdir(), 'fresh-run-'));
    const options = { threadId: 'T', workspace, model: 'x', permission: 'auto', mode: 'code' } as const;
    await service.send(options, 'first', () => undefined);
    const afterFirst = model.sent.length;
    await service.send(options, 'second', () => undefined);

    return { model, afterFirst };
  }

  const joined = (messages: BaseMessage[]) => messages.map((message) => JSON.stringify(message.content)).join('\n');

  test('is told once on a later turn, and not on the first turn, where nothing could have been lost', async () => {
    const { model, afterFirst } = await twoRuns(async () => true);

    assert.doesNotMatch(joined(model.sent[afterFirst - 1]), /started again/);
    assert.match(joined(model.sent[afterFirst]), /started again/);
  });

  test('is told nothing when the computer was not started again, or cannot be asked', async () => {
    for (const isFresh of [async () => false, async () => Promise.reject(new Error('gone'))]) {
      const { model, afterFirst } = await twoRuns(isFresh);
      assert.doesNotMatch(joined(model.sent[afterFirst]), /started again/);
    }
  });
});
