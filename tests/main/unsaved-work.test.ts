// Work that exists only on a temporary computer: finding it, telling the model, and holding an idle computer until it is saved.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { AgentService } from '@mempengy/core/agent/service';
import { MAX_SAVE_REMINDERS } from '@mempengy/core/agent/unsaved-work-guard';
import type { AgentEvent } from '@mempengy/shared/events';
import { startCompute } from '@mempengy/core/workspace/remote/compute-main';
import {
  branchOf,
  describeRepository,
  findUnsavedWorkHere,
  parseUnsavedWork,
  unsavedWorkCommand,
  unsavedWorkInstructions,
  unsavedWorkNote,
  type UnsavedRepository
} from '@mempengy/core/unsaved-work';

const git = (folder: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-C', folder, ...args], {
    encoding: 'utf8',
    stdio: 'pipe'
  });

function repository(parent: string, name: string): string {
  const folder = join(parent, name);
  mkdirSync(folder, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', folder]);
  writeFileSync(join(folder, 'a.txt'), 'one');
  git(folder, 'add', '.');
  git(folder, 'commit', '-q', '-m', 'first');

  return folder;
}

describe('finding work that is not saved', () => {
  test('a repository with changes, one with commits not pushed, and clean ones are told apart', async () => {
    const root = mkdtempSync(join(tmpdir(), 'unsaved-'));
    // Each repository has a remote of its own, so a push is never refused for history it does not share.
    const track = (folder: string, name: string) => {
      const remote = join(root, `${name}.git`);
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
      git(folder, 'remote', 'add', 'origin', remote);
      git(folder, 'push', '-q', 'origin', 'main');
    };

    const dirty = repository(root, 'repos/dirty one');
    track(dirty, 'dirty');
    writeFileSync(join(dirty, 'a.txt'), 'changed');
    writeFileSync(join(dirty, 'new.txt'), 'new');

    const ahead = repository(root, 'projects/p1/files');
    track(ahead, 'ahead');
    writeFileSync(join(ahead, 'b.txt'), 'two');
    git(ahead, 'add', '.');
    git(ahead, 'commit', '-q', '-m', 'second');

    const clean = repository(root, 'repos/clean');
    track(clean, 'clean');

    const local = repository(root, 'scratch/c1/only-here');
    mkdirSync(join(root, 'scratch/plain'), { recursive: true });
    writeFileSync(join(root, 'scratch/plain/notes.txt'), 'not a repository');

    const found = await findUnsavedWorkHere([root]);
    const byFolder = new Map(found.map((entry) => [entry.folder, entry]));

    assert.deepEqual(byFolder.get(dirty), { folder: dirty, branch: 'main', dirtyFiles: 2, unpushedCommits: 0, hasRemote: true });
    assert.deepEqual(byFolder.get(ahead), { folder: ahead, branch: 'main', dirtyFiles: 0, unpushedCommits: 1, hasRemote: true });
    assert.deepEqual(byFolder.get(local), { folder: local, branch: 'main', dirtyFiles: 0, unpushedCommits: 1, hasRemote: false });
    assert.equal(byFolder.has(clean), false, 'a repository whose commits a remote has, with nothing changed, holds nothing');
    assert.equal(found.length, 3);
  });

  test('a folder name with a quote or a space cannot break out of the command', async () => {
    const root = mkdtempSync(join(tmpdir(), 'unsaved-'));
    const odd = repository(root, `it's here; echo hacked`);
    writeFileSync(join(odd, 'x.txt'), 'x');

    const found = await findUnsavedWorkHere([odd]);
    assert.deepEqual(
      found.map((entry) => entry.folder),
      [odd]
    );
    assert.equal(unsavedWorkCommand([`a'b`]).startsWith(`set -- 'a'\\''b'`), true);
  });

  test('nothing is found where there are no repositories, and a line that is not a report is skipped', async () => {
    const empty = await findUnsavedWorkHere([mkdtempSync(join(tmpdir(), 'unsaved-'))]);
    const none = await findUnsavedWorkHere([]);
    assert.deepEqual(empty, []);
    assert.deepEqual(none, []);
    assert.deepEqual(parseUnsavedWork('warning: something\n/a\tmain\tx\t0\t1\nrelative\tmain\t1\t0\t1\n/ok\tmain\t1\t0\t1'), [
      { folder: '/ok', branch: 'main', dirtyFiles: 1, unpushedCommits: 0, hasRemote: true }
    ]);
    assert.deepEqual(parseUnsavedWork('/clean\tmain\t0\t0\t1'), []);
  });

  test('each chat has its own branch name, the same every time, under the prefix the administrator chose', () => {
    assert.equal(branchOf('3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90'), 'pengy/3f2a9c1e');
    assert.equal(branchOf('3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90', 'team-x/'), 'team-x/3f2a9c1e');
    assert.notEqual(branchOf('aaaaaaaa-1'), branchOf('bbbbbbbb-1'));
    assert.equal(branchOf('---'), 'pengy/chat');
  });

  test('the words for the model say what is lost, where, and which branch to save to', () => {
    const repositories: UnsavedRepository[] = [
      { folder: '/w/app', branch: 'main', dirtyFiles: 3, unpushedCommits: 1, hasRemote: true },
      { folder: '/w/scratch', branch: 'main', dirtyFiles: 0, unpushedCommits: 2, hasRemote: false }
    ];
    assert.equal(describeRepository(repositories[0]), '/w/app (branch main): 3 files not committed, 1 commit not pushed');
    assert.match(describeRepository(repositories[1]), /2 commits not pushed, no remote to push to/);
    const note = unsavedWorkNote(repositories, 'pengy/abc');
    assert.match(note, /git push -u origin HEAD:pengy\/abc/);
    assert.match(note, /\/w\/app/);
    assert.match(unsavedWorkNote([repositories[1]], 'pengy/abc'), /cannot be pushed/);
    assert.match(unsavedWorkInstructions('pengy/abc'), /branch pengy\/abc[\s\S]*never force-push/i);
  });
});

/** A model that answers each call with the next line, and keeps what it was sent. */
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

describe('a model about to finish with work not saved', () => {
  const unsaved: UnsavedRepository = { folder: '/w/app', branch: 'main', dirtyFiles: 2, unpushedCommits: 0, hasRemote: true };

  async function run(checker: { branch: string; find: (folders: string[]) => Promise<UnsavedRepository[]> } | undefined) {
    const model = new Scripted({});
    const asked: string[][] = [];
    const service = new AgentService({
      resolveModel: () => model,
      tools: () => [],
      unsavedWork: () =>
        checker && {
          branch: checker.branch,
          find: (folders) => {
            asked.push(folders);

            return checker.find(folders);
          }
        }
    });
    const workspace = mkdtempSync(join(tmpdir(), 'unsaved-run-'));
    const events: AgentEvent[] = [];
    await service.send({ threadId: 'T', workspace, model: 'x', permission: 'auto', mode: 'code' }, 'make the change', (event) => events.push(event));

    return { model, asked, events, workspace };
  }

  const lastText = (messages: BaseMessage[]) => messages.map((message) => JSON.stringify(message.content)).join('\n');

  test('is sent back with what is unsaved and the branch, and the standing instructions name the branch too', async () => {
    let saved = false;
    const { model, asked, workspace } = await run({
      branch: 'pengy/abc12345',
      find: async () => (saved ? [] : ((saved = true), [unsaved]))
    });

    assert.equal(model.sent.length, 2, 'one call, a reminder, one call more');
    assert.match(lastText(model.sent[0]), /branch pengy\/abc12345/);
    assert.match(lastText(model.sent[1]), /This computer is temporary[\s\S]*\/w\/app \(branch main\): 2 files not committed[\s\S]*HEAD:pengy\/abc12345/);
    assert.deepEqual(asked[0], [workspace]);
  });

  test('is sent back no more than twice, and the run still ends', async () => {
    const { model, events } = await run({ branch: 'pengy/x', find: async () => [unsaved] });

    assert.equal(model.sent.length, MAX_SAVE_REMINDERS + 1);
    assert.deepEqual(events.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
  });

  test('is left alone when nothing is unsaved, when the computer keeps its files, and when the computer cannot be asked', async () => {
    const clean = await run({ branch: 'pengy/x', find: async () => [] });
    assert.equal(clean.model.sent.length, 1);
    const kept = await run(undefined);
    assert.equal(kept.model.sent.length, 1);
    assert.doesNotMatch(lastText(kept.model.sent[0]), /This computer is temporary/);
    const broken = await run({
      branch: 'pengy/x',
      find: async () => {
        throw new Error('computer gone');
      }
    });
    assert.equal(broken.model.sent.length, 1);
    assert.deepEqual(broken.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
  });
});

describe('an idle computer that holds work not saved', () => {
  const idleFor = async (options: { unsavedGraceMs: number; waitMs: number; unsaved: () => UnsavedRepository[] }) => {
    let stops = 0;
    const compute = startCompute({
      hubUrl: 'http://127.0.0.1:9',
      dataDir: mkdtempSync(join(tmpdir(), 'idle-')),
      credential: 'pgc_x',
      idleExitMs: 100,
      unsavedGraceMs: options.unsavedGraceMs,
      onIdle: () => void stops++,
      findUnsaved: async () => options.unsaved()
    } as Parameters<typeof startCompute>[0]);
    await sleep(options.waitMs);
    compute.stop();

    return stops;
  };

  test('waits while the work is not saved, and stops once it is', async () => {
    let isSaved = false;
    const stops = idleFor({
      unsavedGraceMs: 60_000,
      waitMs: 1500,
      unsaved: () => (isSaved ? [] : [{ folder: '/w', branch: 'main', dirtyFiles: 1, unpushedCommits: 0, hasRemote: true }])
    });
    await sleep(700);
    isSaved = true;

    assert.equal(await stops, 1);
  });

  test('does not wait for ever: the grace time ends it, and a grace of 0 stops at once', async () => {
    const work = () => [{ folder: '/w', branch: 'main', dirtyFiles: 1, unpushedCommits: 0, hasRemote: true }];

    assert.equal(await idleFor({ unsavedGraceMs: 300, waitMs: 1500, unsaved: work }), 1);
    assert.equal(await idleFor({ unsavedGraceMs: 0, waitMs: 800, unsaved: work }), 1);
    assert.equal(await idleFor({ unsavedGraceMs: 60_000, waitMs: 800, unsaved: work }), 0, 'still waiting');
  });
});
