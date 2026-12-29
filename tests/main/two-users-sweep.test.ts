/**
 * Every channel the server answers, called by someone else. Alice writes everywhere; Bob and the local user then read every channel,
 * Bob writes every channel (with Alice's ids where one takes ids), and Alice reads it all again.
 *
 * A channel must be in {@link CHANNELS} or in {@link EXCLUDED}, so a new one cannot be added without deciding what it may show and change.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mentionsAlice, NOBODY, seedAlice, textOf, TwoUsers, type AliceIds, type Outcome, type User } from '../support/two-users';

const BOB_MARK = 'bobmark';
const OTHERS = ['bob', 'local'] as const;

interface Channel {
  kind: 'read' | 'write';
  args: (ids: AliceIds) => unknown[];
  /** The answer changes by itself (sizes on disk), so two readings are not compared. */
  isVolatile?: true;
  /** The argument is a folder on the server's own disk, which all users share (docs/hub-tenancy.md, known gaps): what is in it is not checked. */
  readsSharedFolder?: true;
  /** The id is only a key in the caller's own settings, which grow with each call: two answers are not compared. */
  isOwnKey?: true;
  /** What it reads is only held while the server runs. */
  forgetsOnRestart?: true;
}

const read = (args: Channel['args'] = () => [], more: Partial<Channel> = {}): Channel => ({ kind: 'read', args, ...more });
const write = (args: Channel['args'] = () => [], more: Partial<Channel> = {}): Channel => ({ kind: 'write', args, ...more });

const thread = (ids: AliceIds) => [ids.threadId];
const document = (ids: AliceIds) => [ids.threadId, ids.docId];
const huddleThread = (ids: AliceIds) => [ids.huddleThreadId];
const session = (ids: AliceIds) => ({ sessionId: ids.sessionId });
const reviewThread = (ids: AliceIds) => ({ sessionId: ids.sessionId, threadId: ids.reviewThreadId });
const bytes = () => new TextEncoder().encode(`${BOB_MARK}-bytes`);

const CHANNELS: Record<string, Channel> = {
  // Chats and projects
  'threads:list': read(),
  'threads:page': read(() => [0, 100]),
  'threads:titles': read(() => ['a', 'work']),
  // Words Alice wrote, without her mark, so that what is found is not mistaken for what was asked.
  'threads:search': read(() => ['answer']),
  'threads:load': read(thread),
  'threads:exportMarkdown': read(thread),
  'threads:environment': read(thread),
  'threads:rewindPreview': read((ids) => [ids.threadId, 0]),
  'sideChats:list': read(thread),
  'chat:attach': read(),
  'chat:snapshot': read(thread),
  'jobs:list': read(thread, { forgetsOnRestart: true }),
  'jobs:output': read((ids) => [ids.jobId, 0], { forgetsOnRestart: true }),
  'workspaces:list': read(),
  'projects:missingFolders': read((ids) => [ids.projectId]),
  'app:library': read(),

  // Files and documents
  'files:search': read((ids) => ['file', 'work', ids.threadId]),
  'files:tree': read(thread),
  'files:read': read((ids) => ['alicemark-file.txt', ids.threadId]),
  'files:changes': read(thread),
  'files:turnChange': read((ids) => [ids.threadId, 'start', 'end', 'alicemark-file.txt']),
  'git:state': read(thread),
  'git:changes': read(thread),
  'folder:details': read(thread),
  'artifacts:list': read(thread),
  'artifacts:get': read(document),
  'artifacts:getBytes': read(document),
  'artifacts:versions': read(document),
  'artifacts:search': read(() => ['document', 'work']),
  // Exports carry the time they were made.
  'artifacts:exportDocx': read(document, { isVolatile: true }),
  'artifacts:exportPdf': read(document, { isVolatile: true }),
  'comments:list': read(document),
  'attachments:data': read((ids) => [ids.attachmentId]),

  // Settings, providers, connectors and skills
  'settings:get': read(),
  'usage:daily': read(() => [30]),
  'usage:chat': read(thread),
  'providers:usage': read((ids) => [ids.providerId, true]),
  'instructions:project': read((ids) => [{ kind: 'project', projectId: ids.projectId }]),
  'places:localProviders': read(),
  'mcp:list': read(),
  'mcp:configured': read(),
  'mcp:pending': read(thread),
  'skills:list': read(),
  'gitCredentials:list': read(),
  'compute:list': read(),
  'compute:folders': read((ids) => [undefined, ids.workspaceId]),
  'data:usage': read(() => [], { isVolatile: true }),
  'data:status': read(),

  // Features
  'contrib:memory:list': read(),
  'contrib:scratchpad:isEnabled': read(),
  'contrib:scratchpad:read': read(thread),
  'contrib:huddle:settings': read(),
  'contrib:huddle:listHats': read(),
  'contrib:huddle:listTeams': read(),
  'contrib:huddle:get': read(huddleThread),
  'contrib:huddle:names': read(huddleThread),
  'contrib:huddle:focus': read(huddleThread),
  'contrib:huddle:replying': read(huddleThread),
  'contrib:web:settings': read(),
  'contrib:codegraph:getSettings': read(),
  'contrib:worker:list': read(),
  'contrib:browser:working': read(),
  'contrib:code-review:getConfig': read(),
  'contrib:code-review:listRecentSessions': read(),
  'contrib:code-review:listSkills': read(),
  'contrib:code-review:readFileLines': read((ids) => [{ ...session(ids), filePath: 'notes.txt' }], { forgetsOnRestart: true }),
  'contrib:code-review:listGitHubRepos': read(),
  'contrib:code-review:listGitHubPrs': read(() => [{ filter: 'authored' }]),
  'contrib:code-review:listGitLabProjects': read(() => ['alicemark.gitlab.test']),
  'contrib:code-review:listGitLabMrs': read(() => [{ serverId: 'alicemark.gitlab.test', filter: 'authored' }]),

  // Writes to what belongs to a chat
  'chat:submit': write((ids) => [ids.threadId, `${BOB_MARK}-message`, []]),
  'agent:send': write((ids) => [ids.threadId, `${BOB_MARK}-message`]),
  'agent:resume': write((ids) => [ids.threadId, [{ type: 'approve' }]]),
  'agent:answer': write((ids) => [ids.threadId, 'call-1', null]),
  'agent:stop': write(thread),
  'agent:resumeLost': write(thread),
  'agent:compact': write(thread),
  'queue:remove': write((ids) => [ids.threadId, 'queued-1']),
  'queue:sendNow': write((ids) => [ids.threadId, 'queued-1']),
  'queue:clear': write(thread),
  'queue:release': write((ids) => [ids.threadId, 'queued-1']),
  'queue:resume': write(thread),
  'subagent:steer': write((ids) => [ids.threadId, 'task-1', `${BOB_MARK}-steer`]),
  'jobs:kill': write((ids) => [ids.jobId]),
  'jobs:clear': write(thread),
  'threads:create': write((ids) => [`${BOB_MARK}-chat`, ids.projectId]),
  'threads:setPlan': write((ids) => [ids.threadId, true]),
  'threads:setMode': write((ids) => [ids.threadId, 'huddle', true]),
  'threads:setPermission': write((ids) => [ids.threadId, 'ask']),
  'threads:setSandbox': write((ids) => [ids.threadId, false]),
  'threads:move': write((ids) => [ids.threadId, null]),
  'threads:moveWorkspace': write((ids) => [ids.threadId, null]),
  'threads:rename': write((ids) => [ids.threadId, `${BOB_MARK}-title`]),
  'threads:fork': write(thread),
  'threads:createSideChat': write((ids) => [ids.threadId, undefined, { type: 'general', label: BOB_MARK, quote: BOB_MARK }]),
  'threads:rewind': write((ids) => [ids.threadId, 0, true]),
  'files:upload': write((ids) => [`${BOB_MARK}.txt`, bytes(), ids.threadId]),
  'files:delete': write((ids) => ['alicemark-file.txt', ids.threadId]),
  'artifacts:new': write((ids) => [ids.threadId, 'doc']),
  'artifacts:rename': write((ids) => [...document(ids), `${BOB_MARK}-document`]),
  'artifacts:save': write((ids) => [...document(ids), `${BOB_MARK}-text`]),
  'artifacts:saveBlocks': write((ids) => [...document(ids), [{ kind: 'insert', after: null, text: `${BOB_MARK}-block` }]]),
  'artifacts:saveBytes': write((ids) => [...document(ids), bytes(), true]),
  'artifacts:holdCursor': write((ids) => [...document(ids), null]),
  'artifacts:restore': write((ids) => [...document(ids), 1]),
  'artifacts:delete': write(document),
  'comments:add': write((ids) => [...document(ids), { quote: 'alicemark-document-text' }, `${BOB_MARK}-comment`]),
  'comments:reply': write((ids) => [ids.threadId, ids.commentId, `${BOB_MARK}-reply`]),
  'comments:resolve': write((ids) => [ids.threadId, ids.commentId, true]),
  'comments:pin': write((ids) => [ids.threadId, ids.commentId, {}]),
  'comments:anchor': write((ids) => [ids.threadId, ids.commentId, { quote: BOB_MARK }, BOB_MARK]),
  'comments:ask': write((ids) => [ids.threadId, ids.commentId]),
  'comments:delete': write((ids) => [ids.threadId, ids.commentId]),
  'attachments:add': write(() => [`${BOB_MARK}.txt`, 'text/plain', bytes()]),
  'attachments:remove': write((ids) => [ids.attachmentId]),

  // Writes to projects and workspaces
  'workspaces:create': write(() => [`${BOB_MARK}-workspace`]),
  'workspaces:rename': write((ids) => [ids.workspaceId, `${BOB_MARK}-renamed`]),
  'projects:create': write((ids) => [ids.workspaceId, `${BOB_MARK}-project`, `${BOB_MARK}-instructions`, null, 'work']),
  'projects:update': write((ids) => [ids.projectId, { name: `${BOB_MARK}-renamed`, instructions: `${BOB_MARK}-instructions` }]),
  'projects:activate': write((ids) => [ids.projectId]),
  'instructions:saveProject': write((ids) => [`${BOB_MARK}-project-file`, { kind: 'thread', threadId: ids.threadId }]),
  'instructions:draft': write((ids) => [ids.threadId, 'project']),
  'projects:delete': write((ids) => [ids.projectId]),
  'workspaces:delete': write((ids) => [ids.workspaceId]),

  // Writes to the user's own settings: Bob's must be his alone
  'settings:update': write(() => [{ permissionMode: 'ask', maxParallelAgents: 3 }]),
  'settings:setContextLimit': write((ids) => [ids.model, 33_333], { isOwnKey: true }),
  'settings:setVariant': write((ids) => [ids.model, ''], { isOwnKey: true }),
  'settings:selectModelVariant': write((ids) => [ids.model, ''], { isOwnKey: true }),
  'settings:setKey': write(() => ['openai', `${BOB_MARK}-openai-key`]),
  'settings:clearKey': write(() => ['openai']),
  'settings:connectOllama': write(() => [`http://${BOB_MARK}-ollama.test:11434`]),
  'settings:finishOnboarding': write(),
  'settings:restartOnboarding': write(),
  'profile:set': write(() => [{ userName: `${BOB_MARK}-name`, personaName: `${BOB_MARK}-persona`, tone: `${BOB_MARK}-tone` }]),
  'instructions:setGlobal': write(() => [`${BOB_MARK}-instructions`]),
  'workspace:set': write(() => [`/${BOB_MARK}/folder`]),
  'providers:addCustom': write(() => [`${BOB_MARK}-provider`, `https://${BOB_MARK}.models.test/v1`, `${BOB_MARK}-key`]),
  'providers:removeCustom': write((ids) => [ids.providerId]),
  'providers:startDeviceAuth': write(() => ['opencode-go']),
  'providers:openAuthUrl': write(() => ['opencode-go']),
  'providers:cancelDeviceAuth': write(() => ['opencode-go']),
  'mcp:add': write(() => [`${BOB_MARK}-connector`, { target: `https://${BOB_MARK}.connector.test/mcp`, secrets: [] }]),
  'mcp:reload': write(),
  'mcp:signin': write(() => ['alicemark-connector']),
  'mcp:cancelsignin': write(() => ['alicemark-connector']),
  'mcp:signout': write(() => ['alicemark-connector']),
  'mcp:remove': write(() => ['alicemark-connector']),
  'skills:toggle': write(() => ['no-such-skill', false]),
  'compute:join': write((ids) => [`${BOB_MARK}-laptop`, ids.workspaceId]),
  'compute:clone': write((ids) => ['https://git.test/repository.git', ids.workspaceId]),
  'compute:remove': write((ids) => [ids.runtimeId]),
  'gitCredentials:add': write(() => [{ label: BOB_MARK, kind: 'password', host: 'alicemark.git.test', username: BOB_MARK, secret: BOB_MARK }]),
  'gitCredentials:setAutoApproved': write((ids) => [ids.credentialId, true]),
  'gitCredentials:remove': write((ids) => [ids.credentialId]),
  'data:cancel': write(),

  // Writes to features
  'contrib:memory:remove': write((ids) => [ids.noteId]),
  'contrib:memory:clear': write(),
  'contrib:scratchpad:write': write((ids) => [ids.threadId, `${BOB_MARK}-scratchpad`]),
  'contrib:scratchpad:setEnabled': write(() => [false]),
  'contrib:web:setSearch': write(() => [{ provider: 'duckduckgo', searxngUrl: `https://${BOB_MARK}.search.test` }]),
  'contrib:web:setKey': write(() => ['brave', `${BOB_MARK}-search-key`]),
  'contrib:web:clearKey': write(() => ['brave']),
  'contrib:codegraph:setEnabled': write(() => [false]),
  'contrib:codegraph:setDirName': write(() => [`.${BOB_MARK}-graph`]),
  'contrib:huddle:updateSettings': write(() => [{ isEnabled: false, budget: 111_111, canHatch: true, hatchLimit: 2, threadLimit: 4, depthLimit: 2 }]),
  'contrib:huddle:saveHat': write((ids) => [{ id: ids.hatId, name: `${BOB_MARK}-expert`, color: 2, short: BOB_MARK, prompt: BOB_MARK }]),
  'contrib:huddle:saveTeam': write((ids) => [{ id: ids.teamId, name: `${BOB_MARK}-team`, hatIds: ['critic'] }]),
  'contrib:huddle:removeHat': write((ids) => [ids.hatId]),
  'contrib:huddle:removeTeam': write((ids) => [ids.teamId]),
  'contrib:huddle:promoteHat': write((ids) => [ids.huddleThreadId, ids.hatId]),
  'contrib:huddle:start': write((ids) => [ids.huddleThreadId, `${BOB_MARK}-goal`, ['critic']]),
  'contrib:huddle:add': write((ids) => [ids.huddleThreadId, 'critic']),
  'contrib:huddle:remove': write((ids) => [ids.huddleThreadId, 'alicemark-expert']),
  'contrib:huddle:clearFocus': write(huddleThread),
  'contrib:huddle:stopFollowUp': write(huddleThread),
  'contrib:huddle:answer': write((ids) => [ids.huddleThreadId, []]),
  'contrib:huddle:end': write(huddleThread),
  'contrib:huddle:stop': write(huddleThread),
  'contrib:huddle:resume': write(huddleThread),
  'contrib:huddle:keepGoing': write(huddleThread),
  'contrib:huddle:removeLimit': write(huddleThread),
  'contrib:huddle:forceStop': write(huddleThread),
  'contrib:huddle:release': write((ids) => [ids.huddleThreadId, { artifactId: ids.docId, part: 'part', actor: 'user' }]),
  'contrib:browser:open': write((ids) => [ids.threadId, 'tab-1', 'https://example.test']),
  'contrib:code-review:setPreferences': write(() => [{ diffLayout: 'unified', showPrivateNotes: true, reviewModel: null }]),
  'contrib:code-review:saveGitLabServer': write(() => [{ baseUrl: `https://${BOB_MARK}.gitlab.test` }]),
  'contrib:code-review:removeGitLabServer': write(() => ['alicemark.gitlab.test']),
  'contrib:code-review:signInGitHubWithToken': write(() => [`${BOB_MARK}-github-token`]),
  'contrib:code-review:signOutGitHub': write(),
  'contrib:code-review:signInGitLabWithToken': write(() => [{ serverId: 'alicemark.gitlab.test', token: `${BOB_MARK}-gitlab-token` }]),
  'contrib:code-review:signOutGitLab': write(() => ['alicemark.gitlab.test']),
  'contrib:code-review:startGitHubSignIn': write(),
  'contrib:code-review:startGitLabSignIn': write(() => ['alicemark.gitlab.test']),
  'contrib:code-review:cancelSignIn': write(() => ['no-such-flow']),
  'contrib:code-review:createComment': write((ids) => [{ ...session(ids), filePath: 'notes.txt', side: 'right', lineStart: 1, body: BOB_MARK }]),
  'contrib:code-review:replyComment': write((ids) => [{ ...reviewThread(ids), body: `${BOB_MARK}-reply` }]),
  'contrib:code-review:setThreadResolved': write((ids) => [{ ...reviewThread(ids), resolved: true }]),
  'contrib:code-review:deleteComment': write((ids) => [{ ...reviewThread(ids), commentId: ids.reviewCommentId }]),
  'contrib:code-review:setFileViewed': write((ids) => [{ ...session(ids), filePath: 'notes.txt', viewed: false }]),
  'contrib:code-review:askPrivateNote': write((ids) => [{ ...session(ids), filePath: 'notes.txt', side: 'right', line: 2, question: BOB_MARK }]),
  'contrib:code-review:dismissPrivateNote': write((ids) => [{ ...session(ids), noteId: 'no-such-note' }]),
  'contrib:code-review:startFullDiffReview': write((ids) => [session(ids)]),
  'contrib:code-review:cancelReviewRun': write(() => ['no-such-run']),
  'contrib:code-review:loadGitDiff': write((ids) => [{ repoPath: ids.repoPath, baseRef: 'HEAD', headRef: '__WORKING_TREE__' }], { readsSharedFolder: true }),

  // Last, because it ends things of Bob's own
  'threads:delete': write(thread)
};

const DESKTOP_ONLY = 'needs the desktop app (a window, a dialog, the shell or the system)';
const NO_DATA = 'holds nothing of a user’s';
const SHARED_ON_DISK = 'plugins and user skills are shared by all users (docs/hub-tenancy.md, known gaps)';
const SHARED_FOLDER = 'takes a folder on the server’s own disk, which all users share (docs/hub-tenancy.md, known gaps)';
const NEEDS_CHROME = 'acts on a browser tab, which takes a running Chrome to open: no tab of Alice’s exists here';
const NEEDS_PULL = 'needs a pull request and a clone of it from a code host, which are not faked';
const OWN_TEST = 'wipes data at the next start: two-users-restart covers data:clear; a server does nothing with data:reset at start';

const excluded = (reason: string, channels: string[]) => Object.fromEntries(channels.map((channel) => [channel, reason]));

const EXCLUDED: Record<string, string> = {
  ...excluded(DESKTOP_ONLY, [
    'workspace:pick',
    'projects:pickFolder',
    'files:open',
    'files:reveal',
    'folder:reveal',
    'folder:openIn',
    'folder:openRepository',
    'threads:export',
    'data:export',
    'data:importPick',
    'data:import',
    'skills:import',
    'skills:reveal',
    'places:list',
    'places:connect',
    'places:invoke',
    'places:libraries',
    'places:library',
    'places:remove',
    'places:shareKey',
    'windows:id',
    'windows:close',
    'windows:setDragActive',
    'windows:paneMovedOut',
    'windows:tearOut',
    'cli:status',
    'cli:install',
    'cli:uninstall',
    'app:takeOpenRequest',
    'capture:choose'
  ]),
  ...excluded(NO_DATA, ['app:environment', 'app:ready', 'server:ping', 'artifacts:blank']),
  ...excluded(SHARED_ON_DISK, [
    'plugins:state',
    'plugins:addMarketplace',
    'plugins:refreshMarketplace',
    'plugins:removeMarketplace',
    'plugins:inspect',
    'plugins:install',
    'plugins:discard',
    'plugins:staged',
    'plugins:toggle',
    'plugins:uninstall',
    'skills:read',
    'skills:create',
    'skills:remove',
    'skills:previewGithub',
    'skills:installGithub',
    'skills:discardGithub',
    'skills:stagedGithub'
  ]),
  ...excluded(SHARED_FOLDER, ['contrib:code-review:listGitRefs', 'contrib:code-review:detectRemote', 'contrib:code-review:detectLocalPull']),
  ...excluded(NEEDS_CHROME, [
    'contrib:browser:close',
    'contrib:browser:bounds',
    'contrib:browser:screenshot',
    'contrib:browser:still',
    'contrib:browser:navigate',
    'contrib:browser:control',
    'contrib:browser:nav',
    'contrib:browser:input'
  ]),
  ...excluded(NEEDS_PULL, ['contrib:code-review:openUrl', 'contrib:code-review:loadGitHubPr', 'contrib:code-review:loadGitLabMr']),
  ...excluded(OWN_TEST, ['data:clear', 'data:reset']),
  'contrib:office:reply': 'answers a request the server has sent to an open Office editor, by its number: none is open here (not covered)'
};

/** A reading with what differs from one moment to the next taken out. */
const settled = (outcome: Outcome) => textOf(outcome).replace(/\b1\d{12}(\.\d+)?\b/g, '<time>');

/** Ids and tokens the server makes up, which differ between two calls that are otherwise answered alike. */
const MADE_UP_IDS = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(custom|team|lt|lc|pn)-[0-9a-f][0-9a-f-]{7,}|pgj_[\w.-]+)/g;

/** An answer with the ids it was asked about taken out, so that the answers for two ids can be compared. */
function withoutIds(outcome: Outcome, ids: AliceIds): string {
  let answer = settled(outcome);
  const asked = [...Object.values(ids), ...Object.values(NOBODY)].filter((id): id is string => typeof id === 'string');
  // The longest first: one id may be the start of another.
  for (const id of asked.sort((first, second) => second.length - first.length)) {
    answer = answer.replaceAll(id, '<id>');
  }

  answer = answer.replace(MADE_UP_IDS, '<id>');

  return outcome.isOk ? answer : answer.replace(/\d+/g, '#');
}

/** Refused as a thing that is not there, which is what the brief allows besides answering as for an id that names nothing. */
const isRefusal = (outcome: Outcome) =>
  !outcome.isOk && /^(Chat not found$|No such chat\.$|No such job\.$|Comment thread not found\.$|There is no artifact #\d+ in this chat)/.test(outcome.error);

const isAboutIds = (channel: Channel, ids: AliceIds) => textOf(channel.args(ids)) !== textOf(channel.args(NOBODY));

describe('the other users’ calls to every channel', () => {
  let server: TwoUsers;
  let ids: AliceIds;
  /** What Bob and the local user read before Alice had written anything, on the channels that take no id of hers. */
  const earlierReadings = new Map<string, string>();
  const aliceReadings = new Map<string, string>();

  const reads = Object.entries(CHANNELS).filter(([, channel]) => channel.kind === 'read');
  const writes = Object.entries(CHANNELS).filter(([, channel]) => channel.kind === 'write');
  // Whether a channel takes ids does not depend on which ids they are, so any two that differ will do before Alice has her own.
  const takesNoId = (channel: Channel) => !isAboutIds(channel, { ...NOBODY, threadId: 'a', docId: 1, huddleThreadId: 'b', projectId: 'c' });

  before(async () => {
    server = await TwoUsers.start();
    for (const user of OTHERS) {
      for (const [name, channel] of reads.filter(([, entry]) => takesNoId(entry) && !entry.isVolatile)) {
        earlierReadings.set(`${user} ${name}`, settled(await server.attempt(user, name, ...channel.args(NOBODY))));
      }
    }

    ids = await seedAlice(server);
    server.outside.signingIn = 'bob';
    for (const [name, channel] of reads) {
      aliceReadings.set(name, settled(await server.attempt('alice', name, ...channel.args(ids))));
    }
  });

  after(async () => {
    await server?.close();
  });

  it('has decided about every channel', () => {
    const channels = Object.keys(server.core.handlers);
    assert.deepEqual(
      channels.filter((channel) => !CHANNELS[channel] && !EXCLUDED[channel]),
      [],
      'channels that are neither in CHANNELS nor in EXCLUDED'
    );
    assert.deepEqual(
      [...Object.keys(CHANNELS), ...Object.keys(EXCLUDED)].filter((channel) => !server.core.handlers[channel]),
      [],
      'entries for channels the server does not have'
    );
  });

  it('gave Alice her own data to start with', () => {
    const seen = [...aliceReadings.values()].join('\n').toLowerCase();
    for (const written of ['chat', 'workspace', 'project', 'file-text', 'document-text', 'comment', 'attachment', 'memory-note', 'scratchpad']) {
      assert.ok(seen.includes(`alicemark-${written}`), `Alice reads her ${written} back`);
    }

    for (const written of ['expert-prompt', 'team', 'instructions', 'persona', 'provider', 'connector', 'search', 'gitlab']) {
      assert.ok(seen.includes(`alicemark-${written}`) || seen.includes(`alicemark.${written}`), `Alice reads her ${written} back`);
    }
  });

  const assertShowsNothing = async (user: User, name: string, channel: Channel) => {
    const answer = await server.attempt(user, name, ...channel.args(ids));
    if (channel.readsSharedFolder) {
      return;
    }

    // A call that names Alice's things may repeat what the caller itself passed; what the server adds must not be hers.
    const passed = textOf(channel.args(ids)).toLowerCase();
    let told = textOf(answer).toLowerCase();
    for (const word of passed.match(/alicemark[\w.-]*/g) ?? []) {
      told = told.replaceAll(word, '<passed>');
    }

    assert.ok(!mentionsAlice(told), `${user} was told of Alice by ${name}: ${told.slice(0, 600)}`);
    if (isAboutIds(channel, ids) && !channel.isOwnKey && !isRefusal(answer)) {
      const nothing = await server.attempt(user, name, ...channel.args(NOBODY));
      assert.equal(withoutIds(answer, ids), withoutIds(nothing, ids), `${name} answers ${user} differently for Alice’s ids than for ids that name nothing`);
    }
  };

  for (const [name, channel] of reads) {
    it(`shows Bob and the local user nothing of Alice's through ${name}`, async () => {
      for (const user of OTHERS) {
        await assertShowsNothing(user, name, channel);
        const earlier = earlierReadings.get(`${user} ${name}`);
        if (earlier !== undefined) {
          const now = settled(await server.attempt(user, name, ...channel.args(ids)));
          assert.equal(now, earlier, `what ${user} reads through ${name} changed when Alice wrote`);
        }
      }
    });
  }

  for (const [name, channel] of writes) {
    it(`gives Bob nothing of Alice's when he writes through ${name}`, async () => {
      await assertShowsNothing('bob', name, channel);
    });
  }

  for (const [name, channel] of reads) {
    if (!channel.isVolatile) {
      it(`leaves what Alice reads through ${name} as it was after Bob's writes`, async () => {
        const now = settled(await server.attempt('alice', name, ...channel.args(ids)));
        assert.ok(!now.includes(BOB_MARK), `Alice is shown Bob’s writing by ${name}: ${now.slice(0, 600)}`);
        assert.equal(now, aliceReadings.get(name));
      });
    }
  }
});

describe('what each user reads after a restart', () => {
  let server: TwoUsers;
  let ids: AliceIds;
  const beforeRestart = new Map<string, string>();
  const reads = Object.entries(CHANNELS).filter(([, channel]) => channel.kind === 'read' && !channel.isVolatile);

  before(async () => {
    server = await TwoUsers.start();
    ids = await seedAlice(server);
    // Her computer does not come back by itself after a restart, so what is read over it is taken without it.
    await server.call('alice', 'compute:remove', ids.runtimeId);
    for (const [name, channel] of reads.filter(([, entry]) => !entry.forgetsOnRestart)) {
      beforeRestart.set(name, settled(await server.attempt('alice', name, ...channel.args(ids))));
    }

    await server.restart();
  });

  after(async () => {
    await server?.close();
  });

  for (const [name, channel] of reads) {
    it(`gives Alice back what she had through ${name}, and the others none of it`, async () => {
      // Only that what was hers before is still there: a restart may forget what was only going on.
      if (mentionsAlice(beforeRestart.get(name) ?? '')) {
        const now = await server.attempt('alice', name, ...channel.args(ids));
        const kept = textOf(now).toLowerCase();
        const lost = (
          beforeRestart
            .get(name)!
            .toLowerCase()
            .match(/alicemark[\w.-]*/g) ?? []
        ).filter((word) => !kept.includes(word));
        assert.deepEqual([...new Set(lost)], [], `Alice no longer reads these through ${name}: ${kept.slice(0, 300)}`);
      }

      if (channel.readsSharedFolder) {
        return;
      }

      for (const user of OTHERS) {
        const passed = textOf(channel.args(ids)).toLowerCase();
        let told = textOf(await server.attempt(user, name, ...channel.args(ids))).toLowerCase();
        for (const word of passed.match(/alicemark[\w.-]*/g) ?? []) {
          told = told.replaceAll(word, '<passed>');
        }

        assert.ok(!mentionsAlice(told), `after a restart ${user} is told of Alice by ${name}: ${told.slice(0, 600)}`);
      }
    });
  }
});
