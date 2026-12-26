import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence';
import assert from 'node:assert/strict';
import { openStores } from '../support/stores';
import { ArtifactStore } from '../../src/main/artifacts';
import { CommentStore } from '../../src/main/comments';
import { HuddleAddressing } from '../../contrib/huddle/server/addressing';
import { HuddleService } from '../../contrib/huddle/server/service';
import { CommentAsks } from '../../src/main/comment-asks';
import type { RunHooks } from '../../src/main/run-hooks';
import { MessageSubmission } from '../../src/main/message-submission';
import { SessionStore } from '../../src/main/sessions';
import { PRESET_HATS } from '../../contrib/huddle/common/hats';
import { MAX_QUEUED } from '../../src/shared/queue';
import type { Attachment } from '../../src/shared/attachments';
import { newHuddleStore } from '../support/huddle-db';

const image: Attachment = { id: 'a1', name: 'a.png', kind: 'image', mime: 'image/png', size: 1 };

/** A chat with the real huddle behind the message box. `log` is every run asked for, in order; `busy` holds the chats that are working. */
async function setup() {
  const { db, threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts);
  const chat = (await threads.create(null, 'm', { title: 'Chat' })).id;
  const huddles = newHuddleStore(db);
  const artifacts = new ArtifactStore(wrapSqliteDatabase(db));
  const comments = new CommentStore(wrapSqliteDatabase(db));
  const busy = new Set<string>();
  const log: { to: string; text: string }[] = [];
  let hasModel = true;
  const runs = {
    start: (threadId: string, text: string) => {
      log.push({ to: huddles.member(threadId)?.name ?? 'facilitator', text });

      return hasModel;
    },
    stop: () => undefined,
    isBusy: (threadId: string) => busy.has(threadId)
  };
  const said: string[] = [];
  const service = new HuddleService({
    huddles,
    threads,
    artifacts,
    comments,
    runs,
    usage: () => 0,
    personaName: () => 'Pengy',
    recordUser: (_id, text) => void said.push(text)
  });
  const addressing = new HuddleAddressing({ service, huddles, hatsOf: () => PRESET_HATS, personaName: () => 'Pengy', isEnabled: () => true });
  const hooks: RunHooks = {
    takeMessage: (id, message) => addressing.takeMessage(id, message),
    beforeMessage: (id, message) => addressing.beforeMessage(id, message),
    onComment: (id, commentId, text) => addressing.onComment(id, commentId, text)
  };
  const submission = new MessageSubmission({ runs, sessions, hooks });
  const commentAsks = new CommentAsks({ comments, submission, hooks, personaName: () => 'Pengy', blocks: () => [] });
  const recipients = () => log.map((run) => run.to);
  const memberNames = () => huddles.members(huddles.active(chat)!.id).map((member) => member.name);

  return {
    chat,
    submission,
    commentAsks,
    service,
    huddles,
    sessions,
    artifacts,
    comments,
    busy,
    log,
    said,
    recipients,
    memberNames,
    loseModel: () => (hasModel = false)
  };
}

const nameOf = (id: string) => PRESET_HATS.find((hat) => hat.id === id)!.name;
const [first, second, third] = PRESET_HATS.map((hat) => hat.name);

test('an ordinary message is sent, or waits when the agent is busy, or is refused when the queue is full', async () => {
  const { chat, submission, sessions, busy, log } = await setup();
  assert.equal(submission.submit(chat, '  hello  '), 'sent');
  assert.deepEqual(log, [{ to: 'facilitator', text: 'hello' }]);
  busy.add(chat);
  for (let i = 0; i < MAX_QUEUED; i++) {
    assert.equal(submission.submit(chat, `m${i}`), 'queued');
  }

  assert.equal(submission.submit(chat, 'one too many'), 'queueFull');
  assert.equal(sessions.snapshot(chat).state.queue?.items.length, MAX_QUEUED);
  assert.equal(log.length, 1);
});

test('a message that cannot start a run, or that is empty, is reported as not sent', async () => {
  const { chat, submission, loseModel } = await setup();
  assert.equal(submission.submit(chat, '   '), 'notSent');
  loseModel();
  assert.equal(submission.submit(chat, 'hello'), 'notSent');
});

test('with the queue full, a message that would start a huddle starts none', async () => {
  const { chat, submission, huddles, busy } = await setup();
  busy.add(chat);
  for (let i = 0; i < MAX_QUEUED; i++) {
    submission.submit(chat, `m${i}`);
  }

  assert.equal(submission.submit(chat, `@${first} and @${second}, review this`), 'queueFull');
  assert.equal(huddles.active(chat), undefined);
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('one expert named is asked alone, and the next message goes to it until the facilitator is named', async () => {
  const { chat, submission, service, huddles, recipients, said } = await setup();
  assert.equal(submission.submit(chat, `@${first} is this right?`), 'taken');
  await settle();
  assert.equal(submission.submit(chat, 'and this?'), 'taken');
  await settle();
  assert.deepEqual(recipients(), [first, first]);
  assert.deepEqual(said, [`@${first} is this right?`, 'and this?']);
  assert.equal(huddles.active(chat), undefined, 'no Huddle session starts');
  assert.equal(service.focusOf(chat)?.name, first);

  assert.equal(submission.submit(chat, '@Pengy, what do you think?'), 'sent');
  assert.equal(service.focusOf(chat), null);
  assert.equal(recipients().at(-1), 'facilitator');
});

test('an attachment goes to the facilitator and ends the conversation with an expert', async () => {
  const { chat, submission, service } = await setup();
  submission.submit(chat, `@${first} hi`);
  await settle();
  assert.equal(submission.submit(chat, 'look at this', [image]), 'sent');
  assert.equal(service.focusOf(chat), null);
});

test('several experts named start a huddle before the facilitator gets the message', async () => {
  const { chat, submission, recipients, memberNames } = await setup();
  assert.equal(submission.submit(chat, `@${first} and @${second}, review this`), 'sent');
  await settle();
  assert.deepEqual(memberNames().sort(), [first, second].sort());
  assert.ok(recipients().includes('facilitator'));
  assert.equal(recipients().length, 3);
});

test('in a running huddle a named member answers alone; a new expert joins and the facilitator gets the message', async () => {
  const { chat, submission, recipients, memberNames, log } = await setup();
  submission.submit(chat, `@${first} and @${second}, review this`);
  await settle();
  log.length = 0;
  assert.equal(submission.submit(chat, `@${first} go on`), 'taken');
  assert.deepEqual(recipients(), [first]);
  assert.equal(submission.submit(chat, `@${third} join us`), 'sent');
  await settle();
  assert.ok(memberNames().includes(third));
  assert.equal(recipients().at(-1), 'facilitator');
});

test('a message that names more experts than a huddle starts with brings them all in', async () => {
  const { chat, submission, service, memberNames } = await setup();
  const everyone = PRESET_HATS.map((hat) => hat.id);
  await service.start(chat, 'Review', everyone.slice(0, 4));
  submission.submit(
    chat,
    everyone
      .slice(4, 6)
      .map((id) => `@${nameOf(id)}`)
      .join(' ')
  );
  await settle();
  assert.equal(memberNames().length, 6);
});

/** Writes a comment with this text, as the user does. */
async function comment({ chat, commentAsks, artifacts }: Awaited<Awaited<ReturnType<typeof setup>>>, body: string) {
  const document = (await artifacts.create(chat, 'Brief', '# Pricing\n\nHigh.\n'));

  return (await commentAsks.add(chat, document.id, { quote: 'High.' }, body));
}

test('a comment that mentions nobody asks nobody', async () => {
  const world = await setup();
  await comment(world, 'Check this before Friday.');
  assert.equal(world.log.length, 0);
});

test('a comment that mentions the agent reaches only it, and waits when it is busy', async () => {
  const world = await setup();
  const added = await comment(world, '@Pengy source?');
  assert.deepEqual(world.recipients(), ['facilitator']);
  assert.match(world.log[0].text, new RegExp(`comment #${added.id} on "High\\."`));

  world.busy.add(world.chat);
  await comment(world, '@Pengy and this?');
  assert.equal(world.log.length, 1);
  assert.equal(world.sessions.snapshot(world.chat).state.queue?.items.length, 1);
});

test('with no huddle, one expert mentioned is asked alone, and the chat keeps replying to whom it did', async () => {
  const world = await setup();
  const added = await comment(world, `@${first} check`);
  await settle();
  assert.deepEqual(world.recipients(), [first]);
  // It is told to answer under the comment, and the chat shows nothing.
  assert.match(world.log[0].text, new RegExp(`artifact_comment_reply tool with id ${added.id}`));
  assert.equal(world.said.length, 0);
  assert.equal(world.service.focusOf(world.chat), null);
  assert.equal(world.huddles.active(world.chat), undefined);
});

test('comments to an expert that is still answering wait, and each gets its own turn and thread', async () => {
  const world = await setup();
  await comment(world, `@${first} one`);
  await settle();
  const member = world.huddles.pastMember(world.chat, PRESET_HATS[0].id)!;
  world.busy.add(member.threadId);
  const second = await comment(world, `@${first} two`);
  await settle();
  const third = await comment(world, `@${first} three`);
  await settle();
  assert.equal(world.log.length, 1);

  world.busy.clear();
  world.service.onTurnEnd(member.threadId);
  assert.match(world.log[1].text, new RegExp(`thread #${second.id} `));
  assert.ok(!world.log[1].text.includes(`thread #${third.id} `));
  world.service.onTurnEnd(member.threadId);
  assert.match(world.log[2].text, new RegExp(`thread #${third.id} `));
});

test('several mentioned are each asked and told of the others, and the agent is not asked unless mentioned', async () => {
  const world = await setup();
  await comment(world, `@${first} @${second} @Pengy compare`);
  await settle();
  assert.deepEqual(world.recipients().sort(), [first, second, 'facilitator'].sort());
  const byTo = (to: string) => world.log.find((entry) => entry.to === to)!.text;
  assert.match(byTo(first), new RegExp(`Also asked: ${second}`));
  assert.match(byTo('facilitator'), new RegExp(`Also asked: ${first}, ${second}`));
});

test('in a huddle, a comment reaches the member it names and brings in the expert who is not one', async () => {
  const world = await setup();
  await world.service.start(world.chat, 'Review', [PRESET_HATS[0].id, PRESET_HATS[1].id]);
  world.log.length = 0;
  const added = await comment(world, `@${first} @${third} check`);
  await settle();
  assert.ok(world.memberNames().includes(third));
  assert.ok(world.log.some((run) => run.to === first && run.text.includes(`comment thread #${added.id}`)));
});

test('an expert that left the huddle joins it again when a comment mentions it', async () => {
  const world = await setup();
  await world.service.start(world.chat, 'Review', [PRESET_HATS[0].id, PRESET_HATS[1].id]);
  world.service.remove(world.chat, first);
  assert.ok(!world.memberNames().includes(first));
  await comment(world, `@${first} still right?`);
  await settle();
  assert.ok(world.memberNames().includes(first));
});
