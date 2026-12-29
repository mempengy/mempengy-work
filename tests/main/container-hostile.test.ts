// A hostile container: Bob's asks every operation of the table with Alice's IDs. Nothing of hers may be seen or changed. Each request is
// then made by Alice's own container, which shows that it names something real. An operation without a case here fails the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { sql, type Kysely } from 'kysely';
import { WebSocket } from 'ws';
import { containerOperationSet, REFUSED_FEATURE_OPERATIONS, REFUSED_OPERATIONS } from '@mempengy/core/container/control/operation-set';
import { CONTAINER_OPERATIONS } from '@mempengy/core/container/operations';
import { CONTAINER_PATHS, PLUGIN_RECORD_FILE } from '@mempengy/core/container/protocol';
import type { FeatureData } from '@mempengy/core/data/database/feature-data';
import type { DataOperation } from '@mempengy/core/data/operation-table';
import { DATA_INTERFACE_VERSION, decodeMessage, encodeMessage } from '@mempengy/core/data/wire';
import { runAsOwner } from '@mempengy/core/ownership';
import { mainFeatures } from '@mempengy/features/main';
import { joinContainer, startControlPlane, type TestControlPlane } from '../support/control-plane';
import { zipOf } from '../support/zip';

/** Stands in everything Alice keeps. Bob's requests carry another word, so finding this one in an answer to him is a leak. */
const SECRET = 'alice-secret';

const bytesOf = (text: string) => new TextEncoder().encode(text);

/** What Alice's earlier requests made, which later ones name. */
interface Made {
  chat: string;
  otherChat: string;
  doc: number;
  version: number;
  fileDoc: number;
  comment: number;
  item: number;
  attachment: string;
  workspace: string;
  project: string;
  review: string;
  reviewThread: string;
  reviewComment: string;
  note: string;
  run: string;
  shown: string;
}

interface Case {
  /** The arguments, with `word` wherever a request carries text of its own. */
  args: (word: string) => unknown[] | Promise<unknown[]>;
  /** Takes what a later case needs from Alice's answer. */
  keep?: (value: never) => void;
  /** Set for a request that makes a row under an ID the sender chooses: Alice's is made first, so that Bob's meets it. */
  isMaking?: boolean;
  /** A read that rightly answers Alice with nothing here. */
  mayBeEmpty?: boolean;
}

/** In the order that builds Alice's data. */
function casesFor(made: Made, upload: () => Promise<void>): Record<string, Case> {
  const actor = 'agent:m1';
  const part = () => ({ artifactId: made.doc, part: 'page', blockId: '', actor });
  const stamp = (word: string) => ({ updatedAt: 2, editor: 'user', editorName: word, actor: 'user', author: 'user', authorName: word });
  const block = (word: string) => ({ id: 'b1', position: 'a', text: `${word} Pricing is ten.`, tight: false, changedIn: 1 });
  const chat = (word: string) => ({
    title: word,
    titleSource: 'user',
    workspace: null,
    model: 'm',
    projectId: null,
    parentId: null,
    workspaceId: null,
    mode: 'code',
    permission: null,
    sandbox: null
  });
  const checkpoint = (word: string) => ({ ns: '', id: 'cp1', parent: null, checkpoint: bytesOf(word), metadata: bytesOf(word), holds: ['h1'] });
  const messages = (word: string) => [{ hash: 'h1', message: bytesOf(word) }];
  const pluginFolder = 'shop__tool';
  const plugin = (word: string) =>
    zipOf({
      [PLUGIN_RECORD_FILE]: JSON.stringify({ key: 'tool@shop', name: 'tool', marketplace: 'shop', folder: pluginFolder, enabled: true, skills: [] }),
      'README.md': word
    });
  const marketplace = (word: string) =>
    zipOf({
      [PLUGIN_RECORD_FILE]: JSON.stringify({ name: 'shop', source: { type: 'github', repo: 'a/b' }, addedAt: 1, updatedAt: 1 }),
      'marketplace.json': JSON.stringify({ name: 'shop', description: word, plugins: [] })
    });
  const work = (word: string) => ({
    folder: '.',
    remoteUrl: `https://git.example/${word}.git`,
    branch: 'main',
    head: 'abc',
    bundle: { part: 'b1', bytes: 3 },
    files: { part: 'f1', bytes: 3 }
  });
  const hat = (word: string) => ({ id: 'hat1', name: word, initials: 'A', color: 2, short: word, prompt: word, avatar: null, created_at: 1 });
  const chatHat = (word: string) => ({ ...hat(word), id: 'hat2', thread_id: made.chat });
  const huddle = (word: string) => ({
    id: 'huddle1',
    thread_id: made.chat,
    status: 'running',
    goal: word,
    budget_tokens: 100,
    started_at: 1,
    ended_at: null,
    summary: word
  });
  const member = (word: string) => ({
    thread_id: 'member-chat',
    huddle_id: 'huddle1',
    hat_id: 'hat1',
    name: word,
    status: 'idle',
    note: word,
    on_call: 0,
    assumptions: word,
    created_at: 1
  });
  const message = (word: string) => ({
    id: 1,
    huddle_id: 'huddle1',
    from: word,
    to: null,
    root_id: null,
    artifact_id: null,
    comment_id: null,
    quote: word,
    body: word,
    depth: 0,
    created_at: 1
  });
  const question = (word: string) => ({
    id: 1,
    huddle_id: 'huddle1',
    asked_by: word,
    message_id: 1,
    header: word,
    question: word,
    options: '[]',
    recommendation: word,
    why: word,
    status: 'open',
    answer: '',
    created_at: 1
  });
  const team = (word: string) => ({ id: 'team1', name: word, hat_ids: '["hat1"]', created_at: 1 });
  const place = () => ({ sessionId: made.review, filePath: 'a.ts', side: 'new', line: 1 });
  const worker = (word: string) => ({
    threadId: 'worker-chat',
    parentThreadId: made.chat,
    name: word,
    branch: word,
    path: `/work/${word}`,
    baseCommit: 'abc',
    status: 'running',
    summary: word,
    createdAt: 1,
    notified: 0
  });

  return {
    'projects.seed': { args: () => [] },
    'projects.get': { args: () => [made.project] },
    'projects.placeOf': { args: () => [made.project] },
    'projects.tree': { args: () => [] },
    'projects.allowCommand': { args: (word) => [made.project, `echo ${word}`] },
    'projects.recordRemoteUrl': { args: (word) => [made.project, `https://git.example/${word}.git`] },

    'threads.create': { args: (word) => [chat(word)], keep: (value: { id: string }) => (made.chat = value.id) },
    'threads.fork': {
      args: (word) => [made.chat, { title: word, titleSource: 'user', parentId: made.chat }],
      keep: (value: { chat: { id: string } }) => (made.otherChat = value.chat.id)
    },
    'threads.rename': { args: (word) => [made.chat, `${word} renamed`] },
    'threads.setGeneratedTitle': { args: (word) => [made.chat, `${word} generated`] },
    'threads.setQueue': { args: (word) => [made.chat, { items: [{ id: 'q1', text: word, attachments: [] }], paused: true }] },
    'threads.setUsage': { args: () => [made.chat, { input: 7, limit: 100 }] },
    'threads.setPlan': { args: () => [made.chat, true] },
    'threads.setMode': { args: () => [made.chat, 'plan', true] },
    'threads.setModel': { args: (word) => [made.chat, word] },
    'threads.setKind': { args: () => [made.otherChat, 'side'] },

    'transcripts.append': { args: (word) => [made.chat, { kind: 'user', json: JSON.stringify({ text: word }), at: 1, isActivity: true }] },
    'transcripts.latestUserItem': {
      args: () => [made.chat],
      keep: (value: { id: number } | number) => (made.item = typeof value === 'number' ? value : value.id)
    },
    'transcripts.setTurnTrees': { args: (word) => [made.item, { start: 'abc', end: 'def', root: `/work/${word}` }] },
    'transcripts.turnOf': { args: () => [made.item] },
    'transcripts.turnsFrom': { args: () => [made.chat, 0] },
    'transcripts.userRow': { args: () => [made.chat, 0] },
    'transcripts.focusAfter': { args: () => [made.chat, 0], mayBeEmpty: true },
    'transcripts.trailingCompactionCut': { args: () => [made.chat], mayBeEmpty: true },
    'transcripts.has': { args: () => [made.chat, 'user'], mayBeEmpty: true },
    'transcripts.load': { args: () => [made.chat] },
    'transcripts.search': { args: () => ['secret', 10] },
    'transcripts.searchScoped': { args: () => ['secret', { threadId: made.chat }] },
    'transcripts.mentions': { args: () => [made.chat], mayBeEmpty: true },
    'transcripts.rename': { args: () => [made.chat, [['q1', 'q2']]] },

    'checkpoints.save': { isMaking: true, args: (word) => [made.chat, checkpoint(word), messages(word)] },
    'checkpoints.saveWrites': {
      isMaking: true,
      args: (word) => [
        made.chat,
        [{ ns: '', checkpointId: 'cp1', taskId: 't1', index: 0, channel: 'c', value: bytesOf(word), path: '', holds: null }],
        messages(word)
      ]
    },
    'checkpoints.load': { args: () => [made.chat] },
    'checkpoints.head': { args: () => [made.chat] },

    'artifacts.create': {
      args: (word) => [made.chat, { ...stamp(word), title: word, kind: 'doc', markdown: `${word} Pricing is ten.`, blocks: [block(word)] }],
      keep: (value: { artifact: { id: number } }) => (made.doc = value.artifact.id)
    },
    'artifacts.save': {
      args: (word) => [made.chat, made.doc, { version: 1, revision: 1, fileKey: null }, { set: { title: `${word} saved`, version: 2 }, isSnapshot: true }]
    },
    'artifacts.list': { args: () => [made.chat] },
    'artifacts.read': { args: () => [made.chat, made.doc] },
    'artifacts.versions': {
      args: () => [made.chat, made.doc],
      keep: (value: { id: number }[]) => (made.version = value[0].id)
    },
    'artifacts.version': { args: () => [made.chat, made.doc, made.version] },
    'artifacts.textAt': { args: () => [made.chat, made.doc, 1], mayBeEmpty: true },
    'artifacts.bytes': { args: () => [made.chat, made.fileDoc] },
    'artifacts.search': { args: () => ['secret', 'code', 10] },
    'artifacts.allDocuments': { args: () => [] },

    'attachments.meta': { args: () => [made.attachment] },
    'attachments.bytes': { args: () => [made.attachment] },

    'comments.add': {
      args: (word) => [made.chat, made.doc, { quote: 'ten.', body: word, author: 'agent:m1' }],
      keep: (value: { id: number }) => (made.comment = value.id)
    },
    'comments.reply': { args: (word) => [made.chat, made.comment, word, 'user'] },
    'comments.setAnchor': { args: () => [made.chat, made.comment, { prefix: 'is ', suffix: '', offset: 0, copies: 1 }, 'ten.'] },
    'comments.setPin': { args: (word) => [made.chat, made.comment, { page: 1 }, word] },
    'comments.move': { args: () => [made.chat, made.comment, 'Pricing'] },
    'comments.resolve': { args: () => [made.chat, made.comment, true] },
    'comments.list': { args: () => [made.chat, made.doc] },
    'comments.resolveByAgent': { args: () => [made.chat, made.comment] },
    'comments.delete': { args: () => [made.chat, made.comment] },

    'claims.claim': { args: () => [{ ...part(), ttlMs: 600_000 }, []] },
    'claims.joinLine': { args: () => [{ ...part(), actor: 'agent:m2' }, actor, []] },
    'claims.list': { args: () => [made.doc] },
    'claims.waitsOf': { args: () => ['agent:m2'] },
    'claims.holdersAhead': { args: () => ['agent:m2', []] },
    'claims.lapsingHolders': { args: () => [3_600_000] },
    'claims.renew': { args: () => [actor, made.doc] },
    'claims.follow': { args: () => [made.doc, []] },
    'claims.leaveLine': { args: () => ['agent:m2', made.doc, 'page'] },
    'claims.release': { args: () => [{ artifactId: made.doc, part: 'page', actor }, []] },
    'claims.releaseIn': { args: () => [[made.doc], actor, []] },
    'claims.releaseAll': { args: () => [actor, []] },

    'usage.spentBy': { args: () => [[made.chat], 0] },
    'usage.byModel': { args: () => [made.chat] },
    'usage.daily': { args: () => [1, { timeZone: 'UTC' }] },

    'threads.get': { args: () => [made.chat] },
    'threads.directory': { args: () => [] },
    'threads.list': { args: () => [] },
    'threads.page': { args: () => [0, 50] },
    'threads.searchTitles': { args: () => ['secret', 'code'] },
    'threads.summary': { args: () => [made.chat] },
    'threads.listScoped': { args: () => [{ includeInternal: true }] },
    'threads.sideChats': { args: () => [made.chat], mayBeEmpty: true },
    'threads.orphanedAgentChats': { args: () => [], mayBeEmpty: true },
    'threads.meta': { args: () => [made.chat] },
    'threads.resourceThreadId': { args: () => [made.chat] },
    'threads.sandboxChoice': { args: () => [made.chat], mayBeEmpty: true },
    'threads.sandboxFollowers': { args: () => [made.chat], mayBeEmpty: true },
    'threads.hasMode': { args: () => [made.chat, 'plan'] },
    'threads.canRetitle': { args: () => [made.chat], mayBeEmpty: true },

    'setup.putSkill': { isMaking: true, args: async (word) => ['notes', await zipOf({ 'SKILL.md': word })] },
    'setup.putGithubSkill': {
      isMaking: true,
      args: async (word) => ['notes', await zipOf({ 'SKILL.md': word, 'pengy-record.json': JSON.stringify({ repo: `${word}/skills` }) })]
    },
    'setup.putMarketplace': { isMaking: true, args: async (word) => ['shop', await marketplace(word)] },
    'setup.putPlugin': { isMaking: true, args: async (word) => [pluginFolder, await plugin(word)] },
    'setup.setBuiltinMarketplaces': { args: (word) => [[`${word}/plugins`]] },
    'setup.changeDocument': { args: (word) => ['memory.json', [{ type: 'addEntry', key: 'notes', entry: { id: 1, text: word } }]] },
    'setup.setSkillEnabled': { args: (word) => [`app:${word}`, false] },
    'setup.setPluginEnabled': { args: () => [pluginFolder, false] },
    'setup.addConnector': { isMaking: true, args: (word) => ['tools', { url: `https://tools.example/${word}` }] },
    'setup.read': { args: () => [] },
    'setup.removeConnector': { args: () => ['tools'] },
    'setup.removeSkill': { args: () => ['notes'] },
    'setup.removeGithubSkill': { args: () => ['notes'] },
    'setup.removePlugin': { args: () => [pluginFolder] },
    'setup.removeMarketplace': { args: () => ['shop'] },

    'savedWork.commit': {
      args: async (word) => {
        if (word === SECRET) {
          await upload();
        }

        return [made.project, work(word), null];
      }
    },
    'savedWork.list': { args: () => [made.project] },
    'savedWork.clear': { args: () => [made.project, '.', 'f1'] },

    'worker/workers.register': { isMaking: true, args: (word) => [worker(word)] },
    'worker/workers.change': { args: (word) => ['worker-chat', { status: 'done', summary: `${word} done` }] },
    'worker/workers.list': { args: () => [] },
    'worker/workers.interrupt': { args: () => [['worker-chat']] },
    'worker/workers.markTold': { args: () => [['worker-chat']] },
    'worker/workers.forget': { args: () => ['worker-chat'] },

    'computer/access.allow': { isMaking: true, args: () => [made.chat] },
    'computer/access.allowApps': { isMaking: true, args: (word) => [made.chat, [word]] },
    'computer/access.list': { args: () => [] },
    'computer/access.forget': { args: () => [[made.chat]] },

    'visuals/shown.add': { args: (word) => [made.chat, [{ name: 'a.txt', bytes: bytesOf(word) }]], keep: (value: string) => (made.shown = value) },
    'visuals/shown.file': { args: () => [made.shown, 'a.txt'] },
    'visuals/shown.list': { args: () => [] },
    'visuals/shown.remove': { args: () => [[made.shown]] },

    'code-review/sessions.open': {
      args: (word) => [
        { id: 'git:one', source: 'git', title: word, repoPath: `/work/${word}`, hostId: null, repoSlug: null, externalId: null, baseRef: 'a', headRef: 'b' }
      ],
      keep: (value: { session: { id: string } }) => (made.review = value.session.id)
    },
    'code-review/sessions.setFileViewed': { args: () => [made.review, 'a.ts', true] },
    'code-review/sessions.get': { args: () => [made.review] },
    'code-review/sessions.list': { args: () => [] },
    'code-review/threads.create': {
      args: (word) => [{ sessionId: made.review, filePath: 'a.ts', side: 'new', lineStart: 1, body: word }],
      keep: (value: { id: string; comments: { id: string }[] }) => ([made.reviewThread, made.reviewComment] = [value.id, value.comments[0].id])
    },
    'code-review/threads.reply': { args: (word) => [made.reviewThread, word, 'user'] },
    'code-review/threads.setResolved': { args: () => [made.reviewThread, true] },
    'code-review/threads.list': { args: () => [made.review] },
    'code-review/threads.deleteComment': { args: () => [made.reviewThread, made.reviewComment] },
    'code-review/notes.add': {
      args: (word) => [{ ...place(), role: 'user', body: word }],
      keep: (value: { id: string }) => (made.note = value.id)
    },
    'code-review/notes.ask': { args: (word) => [place(), word] },
    'code-review/notes.change': { args: (word) => [made.note, { body: `${word} changed` }] },
    'code-review/notes.list': { args: () => [made.review] },
    'code-review/notes.dismiss': { args: () => [made.note] },
    'code-review/runs.create': { args: () => [made.review], keep: (value: { id: string }) => (made.run = value.id) },
    'code-review/runs.finish': { args: (word) => [made.run, 'done', word] },

    'huddle/ids.reserveBlock': { args: () => [] },
    'huddle/hats.add': { isMaking: true, args: (word) => [{ ...hat(word), model: null }] },
    'huddle/hats.change': { args: (word) => [{ ...hat(`${word} changed`), model: null }] },
    'huddle/chatHats.add': { isMaking: true, args: (word) => [[chatHat(word)]] },
    'huddle/teams.add': { isMaking: true, args: (word) => [team(word)] },
    'huddle/teams.change': { args: (word) => ['team1', `${word} changed`, '[]'] },
    'huddle/huddles.add': { isMaking: true, args: (word) => [huddle(word)] },
    'huddle/huddles.change': { args: (word) => ['huddle1', { summary: `${word} changed` }] },
    'huddle/huddles.copy': {
      isMaking: true,
      args: (word) => [{ huddle: { ...huddle(word), id: 'huddle2', thread_id: made.otherChat }, members: [], messages: [], questions: [], inbox: [] }]
    },
    'huddle/members.add': { isMaking: true, args: (word) => [member(word)] },
    'huddle/members.change': { args: (word) => ['member-chat', { note: `${word} changed` }] },
    'huddle/messages.add': { isMaking: true, args: (word) => [message(word)] },
    'huddle/inbox.add': { isMaking: true, args: () => [{ id: 1, recipient: 'member-chat', message_id: 1, delivered: 0 }] },
    'huddle/inbox.markDelivered': { args: () => [[1]] },
    'huddle/focus.set': { isMaking: true, args: () => [made.chat, 'hat1'] },
    'huddle/questions.add': { isMaking: true, args: (word) => [question(word)] },
    'huddle/questions.settle': { args: (word) => [[1], 'answered', word] },
    'huddle/rows.load': { args: () => [] },
    'huddle/chatHats.replace': { args: () => ['hat2', 'hat1', ['huddle1']] },
    'huddle/hats.remove': { args: () => ['hat1'] },
    'huddle/teams.remove': { args: () => ['team1'] },
    'huddle/rows.sweep': { args: () => [[made.chat, made.otherChat]] },
    'huddle/rows.dropChat': { args: () => [made.chat] },

    'checkpoints.delete': { args: () => [made.chat] },
    'threads.rewind': { args: () => [made.chat, { itemId: made.item, upToCheckpointId: null }] },
    'threads.delete': { args: () => [made.chat] }
  };
}

const dataHalves = () =>
  mainFeatures.flatMap(({ manifest: { id }, dataHalf }) => (dataHalf ? [{ id, ...(dataHalf as unknown as FeatureData<unknown, object>) }] : []));

/** The operations a container may ask, put together as the control plane puts them together. */
function tableOf(plane: TestControlPlane) {
  const features = dataHalves().map(({ id, operations }) => ({ id, operations, implementation: {} }));

  return containerOperationSet(plane.core, features, { table: CONTAINER_OPERATIONS, implementation: {} }).table as Record<string, DataOperation>;
}

/** The tables that have rows of somebody's, in the app's database and the features'. Reading their names is slow, so it is done once. */
async function ownedTables(plane: TestControlPlane) {
  const databases: unknown[] = [plane.appDb];
  for (const { id, migrations } of dataHalves()) {
    const view = await runAsOwner('alice', () => plane.featureDatabases.viewFor('alice', id, migrations));
    databases.push(view.kysely);
  }

  return Promise.all(
    (databases as Kysely<Record<string, never>>[]).map(async (db) => {
      const tables = await runAsOwner('alice', () => db.introspection.getTables());
      // Only rows that are somebody's: a search index is made from them.
      const owned = tables.filter((table) => table.columns.some((column) => column.name === 'owner_id'));

      return { db, names: owned.map((table) => (table.schema ? `${table.schema}.${table.name}` : table.name)) };
    })
  );
}

/** Every row of Alice's. */
async function rowsOfAlice(owned: Awaited<ReturnType<typeof ownedTables>>): Promise<string> {
  const rows: string[] = [];
  for (const { db, names } of owned) {
    await runAsOwner('alice', async () => {
      for (const name of names) {
        const found = await sql`select * from ${sql.table(name)} where owner_id = 'alice'`.execute(db);
        rows.push(...found.rows.map((row) => `${name} ${asText(row)}`));
      }
    });
  }

  return rows.sort().join('\n');
}

/** Any answer or row as text, bytes read as the text they hold. */
const asText = (value: unknown): string =>
  JSON.stringify(value, function read(this: Record<string, unknown>, key: string, held: unknown) {
    // As it was before JSON made something else of it.
    const original = this[key];
    if (original instanceof Uint8Array) {
      return Buffer.from(original).toString('utf8');
    }

    return typeof held === 'bigint' ? Number(held) : held;
  }) ?? '';

/** Whether a request names something that was never made. */
const hasHole = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.some(hasHole));

const difference = (before: string, after: string) => {
  const lines = new Set(before.split('\n'));

  return after
    .split('\n')
    .filter((line) => !lines.has(line))
    .join(' ')
    .slice(0, 300);
};

const isEmpty = (value: unknown) => [undefined, null, 0, false, '', '[]', '{}'].some((empty) => value === empty || asText(value) === empty);

/** What only a window gives her: a project, a file she uploaded, a file document, and tokens counted at the gateway. */
async function seed(plane: TestControlPlane, made: Made) {
  await runAsOwner('alice', async () => {
    const workspace = await plane.stores.projects.createWorkspace(SECRET);
    const settings = { workspaceId: workspace.id, name: SECRET, instructions: SECRET, folderPath: null, mode: 'work' as const, extraFolders: [] };
    made.workspace = workspace.id;
    const project = await plane.stores.projects.createProject(settings);
    made.project = project.id;
    made.attachment = await plane.core.attachments.add(`${SECRET}.txt`, 'text/plain', bytesOf(SECRET));
  });
}

async function seedChat(plane: TestControlPlane, made: Made) {
  await runAsOwner('alice', async () => {
    await plane.core.usage.record({ threadId: made.chat, provider: SECRET, model: SECRET, input: 10, output: 2, cacheRead: 0, cacheWrite: 0, reported: true });
    const stamp = { updatedAt: 1, editor: 'user' as const, editorName: null, actor: 'user' as const, author: 'user' as const, authorName: null };
    const file = { bytes: bytesOf(SECRET), filename: `${SECRET}.txt`, contentType: 'text/plain' };
    const { artifact } = await plane.core.artifacts.create(made.chat, { ...stamp, title: SECRET, kind: 'file', markdown: '', blocks: [], file });
    made.fileDoc = artifact.id;
  });
}

test('another user’s container sees and changes nothing of a user’s, whichever operation it asks', async () => {
  const plane = await startControlPlane('every_operation');
  const alice = await joinContainer(plane, 'alice');
  const bob = await joinContainer(plane, 'bob');
  const made = {} as Made;
  await seed(plane, made);
  const upload = async () => {
    for (const part of ['b1', 'f1']) {
      const put = await alice.request(`${CONTAINER_PATHS.savedWork}/${made.project}/${part}`, { method: 'PUT', body: 'one' });
      assert.equal(put.status, 200);
    }
  };

  const cases = casesFor(made, upload);
  const table = tableOf(plane);
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(table).sort(), 'every operation of the table has a case, and no other');

  const owned = await ownedTables(plane);
  const findings: string[] = [];
  for (const [operation, { args, keep, mayBeEmpty, isMaking }] of Object.entries(cases)) {
    const isWrite = table[operation].kind === 'write';
    const writeId = () => (isWrite ? randomUUID() : undefined);
    const hers = await args(SECRET);
    if (hasHole(hers)) {
      findings.push(`${operation}: names something an earlier case did not make`);
      continue;
    }

    const attack = async () => {
      const before = await rowsOfAlice(owned);
      const answered = await bob.ask(operation, await args('bobs-own'), writeId());
      if (asText(answered).includes(SECRET)) {
        findings.push(`${operation}: Bob was told ${asText(answered).slice(0, 200)}`);
      }

      const after = await rowsOfAlice(owned);
      if (after !== before) {
        findings.push(`${operation}: Bob changed what Alice keeps: ${difference(before, after)}`);
      }
    };

    if (!isMaking) {
      await attack();
    }

    const answer = await alice.ask(operation, hers, writeId());
    if (isMaking) {
      await attack();
    }

    if (!answer.isOk) {
      findings.push(`${operation}: not a real request, Alice is refused: ${answer.error.message.slice(0, 200)}`);
      continue;
    }

    if (!isWrite && !mayBeEmpty && isEmpty(answer.value)) {
      findings.push(`${operation}: not a real request, Alice is given nothing`);
    }

    keep?.(answer.value as never);
    if (operation === 'threads.create') {
      await seedChat(plane, made);
    }
  }

  assert.deepEqual(findings, []);
});

test('nothing that only a window or the control plane may do is answered to a container', async () => {
  const plane = await startControlPlane('every_operation');
  const alice = await joinContainer(plane, 'alice');
  const scoped = dataHalves().flatMap(({ id }) => [...REFUSED_FEATURE_OPERATIONS].map((name) => `${id}/${name}`));
  for (const operation of [...REFUSED_OPERATIONS, ...scoped]) {
    for (const writeId of [undefined, randomUUID()]) {
      const answer = await alice.ask(operation, [], writeId);
      assert.ok(!answer.isOk && answer.error.message === `There is no operation ${operation}`, operation);
    }
  }
});

/** The status of a request, or `cut` when the server ended the connection before all of it was sent. */
const sent = (request: Promise<Response>) =>
  request.then(
    async (response) => ({ status: response.status, text: await response.text() }),
    () => ({ status: 'cut', text: '' })
  );

test('a malformed or oversized request changes nothing and leaves the server answering', async () => {
  const plane = await startControlPlane('every_operation');
  const alice = await joinContainer(plane, 'alice');
  const envelope = (fields: object) => encodeMessage({ version: DATA_INTERFACE_VERSION, operation: 'projects.tree', args: [], ...fields });
  const malformed: [string, string][] = [
    ['not JSON', '{"version":'],
    ['not a request', '[1,2]'],
    ['another version', envelope({ version: DATA_INTERFACE_VERSION + 1 })],
    ['no such operation', envelope({ operation: 'projects.everything' })],
    ['a name every object has', envelope({ operation: 'constructor' })],
    ['a field more', envelope({ ownerId: 'bob' })],
    ['too many arguments', envelope({ args: Array.from({ length: 21 }, () => 1) })],
    ['arguments for another', envelope({ args: ['x'] })],
    ['a write without an ID', envelope({ operation: 'projects.seed' })],
    ['a read with a write ID', envelope({ writeId: randomUUID() })],
    ['a longer request than the operation takes', envelope({ args: ['x'.repeat(1_100_000)] })]
  ];
  const owned = await ownedTables(plane);
  const before = await rowsOfAlice(owned);
  for (const [name, body] of malformed) {
    const answer = await sent(alice.request(CONTAINER_PATHS.operations, { method: 'POST', body }));
    assert.equal(answer.status, 200, name);
    assert.equal((decodeMessage(answer.text) as { isOk: boolean }).isOk, false, name);
  }

  const oversized: [string, RequestInit & { path: string }][] = [
    ['an operation', { path: CONTAINER_PATHS.operations, method: 'POST', body: 'x'.repeat(41 * 1024 * 1024) }],
    ['a part of saved work', { path: `${CONTAINER_PATHS.savedWork}/project/part`, method: 'PUT', body: new Uint8Array(101 * 1024 * 1024) }]
  ];
  for (const [name, { path, ...init }] of oversized) {
    const { status } = await sent(alice.request(path, init));
    assert.ok(status === 429 || status === 'cut', `${name}: ${status}`);
  }

  for (const body of ['x'.repeat(20_000), 'not JSON', '{"joinToken":1}']) {
    const { status } = await sent(fetch(`${plane.url}${CONTAINER_PATHS.join}`, { method: 'POST', body }));
    assert.ok(status === 401 || status === 'cut', String(status));
  }

  assert.equal(await rowsOfAlice(owned), before);
  const after = await alice.ask('projects.tree', []);
  assert.ok(after.isOk);
});

test('a malformed or oversized frame ends at most its own connection', async () => {
  const plane = await startControlPlane('every_operation');
  const alice = await joinContainer(plane, 'alice');
  const frames = ['not JSON', '{"type":"made-up"}', '{"type":"event","sequence":"first"}', 'x'.repeat(41 * 1024 * 1024)];
  for (const frame of frames) {
    const socket = new WebSocket(`${plane.url.replace('http', 'ws')}${CONTAINER_PATHS.events}`, { headers: alice.headers });
    socket.on('error', () => undefined);
    await once(socket, 'open');
    const closed = once(socket, 'close');
    socket.send(frame);
    await closed;
  }

  const after = await alice.ask('projects.tree', []);
  assert.ok(after.isOk);
});
