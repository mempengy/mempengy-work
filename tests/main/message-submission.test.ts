import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../support/stores';
import { ArtifactStore } from '../../src/main/artifacts';
import { CommentStore } from '../../src/main/comments';
import { HuddleAddressing } from '../../src/main/huddle/addressing';
import { HuddleService } from '../../src/main/huddle/service';
import { HuddleStore } from '../../src/main/huddle/store';
import { MessageSubmission } from '../../src/main/message-submission';
import { SessionStore } from '../../src/main/sessions';
import { MAX_MEMBERS, PRESET_HATS } from '../../src/shared/huddle/hats';
import { MAX_QUEUED } from '../../src/shared/queue';
import type { Attachment } from '../../src/shared/attachments';

const image: Attachment = { id: 'a1', name: 'a.png', kind: 'image', mime: 'image/png', size: 1 };

/** A chat with the real huddle behind the message box. `log` is every run asked for, in order; `busy` holds the chats that are working. */
function setup() {
  const { db, threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts);
  const chat = threads.create(null, 'm', { title: 'Chat' }).id;
  const huddles = new HuddleStore(db);
  const artifacts = new ArtifactStore(db);
  const comments = new CommentStore(db);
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
  const addressing = new HuddleAddressing({ service, huddles, hatsOf: () => PRESET_HATS, personaName: () => 'Pengy' });
  const submission = new MessageSubmission({
    runs,
    sessions,
    hooks: {
      takeMessage: (id, message) => addressing.takeMessage(id, message),
      beforeMessage: (id, message) => addressing.beforeMessage(id, message),
      onComment: (id, commentId, text) => addressing.onComment(id, commentId, text)
    }
  });
  const recipients = () => log.map((run) => run.to);
  const memberNames = () => huddles.members(huddles.active(chat)!.id).map((member) => member.name);

  return { chat, submission, service, huddles, sessions, artifacts, comments, busy, log, said, recipients, memberNames, loseModel: () => (hasModel = false) };
}

const nameOf = (id: string) => PRESET_HATS.find((hat) => hat.id === id)!.name;
const [first, second, third] = PRESET_HATS.map((hat) => hat.name);

test('an ordinary message is sent, or waits when the agent is busy, or is refused when the queue is full', () => {
  const { chat, submission, sessions, busy, log } = setup();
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

test('a message that cannot start a run, or that is empty, is reported as not sent', () => {
  const { chat, submission, loseModel } = setup();
  assert.equal(submission.submit(chat, '   '), 'notSent');
  loseModel();
  assert.equal(submission.submit(chat, 'hello'), 'notSent');
});

test('with the queue full, a message that would start a huddle starts none', () => {
  const { chat, submission, huddles, busy } = setup();
  busy.add(chat);
  for (let i = 0; i < MAX_QUEUED; i++) {
    submission.submit(chat, `m${i}`);
  }

  assert.equal(submission.submit(chat, `@${first} and @${second}, review this`), 'queueFull');
  assert.equal(huddles.active(chat), undefined);
});

test('one expert named is asked alone, and the next message goes to it until the facilitator is named', () => {
  const { chat, submission, service, huddles, recipients, said } = setup();
  assert.equal(submission.submit(chat, `@${first} is this right?`), 'experts');
  assert.equal(submission.submit(chat, 'and this?'), 'experts');
  assert.deepEqual(recipients(), [first, first]);
  assert.deepEqual(said, [`@${first} is this right?`, 'and this?']);
  assert.equal(huddles.active(chat), undefined, 'no Huddle session starts');
  assert.equal(service.focusOf(chat)?.name, first);

  assert.equal(submission.submit(chat, '@Pengy, what do you think?'), 'sent');
  assert.equal(service.focusOf(chat), null);
  assert.equal(recipients().at(-1), 'facilitator');
});

test('an attachment goes to the facilitator and ends the conversation with an expert', () => {
  const { chat, submission, service } = setup();
  submission.submit(chat, `@${first} hi`);
  assert.equal(submission.submit(chat, 'look at this', [image]), 'sent');
  assert.equal(service.focusOf(chat), null);
});

test('several experts named start a huddle before the facilitator gets the message', () => {
  const { chat, submission, recipients, memberNames } = setup();
  assert.equal(submission.submit(chat, `@${first} and @${second}, review this`), 'sent');
  assert.deepEqual(memberNames().sort(), [first, second].sort());
  assert.equal(recipients().at(-1), 'facilitator');
  assert.equal(recipients().length, 3);
});

test('in a running huddle a named member answers alone; a new expert joins and the facilitator gets the message', () => {
  const { chat, submission, recipients, memberNames, log } = setup();
  submission.submit(chat, `@${first} and @${second}, review this`);
  log.length = 0;
  assert.equal(submission.submit(chat, `@${first} go on`), 'experts');
  assert.deepEqual(recipients(), [first]);
  assert.equal(submission.submit(chat, `@${third} join us`), 'sent');
  assert.ok(memberNames().includes(third));
  assert.equal(recipients().at(-1), 'facilitator');
});

test('a message that names more experts than fit is refused whole: nobody joins and nothing is sent', () => {
  const { chat, submission, service, memberNames, log } = setup();
  const everyone = PRESET_HATS.map((hat) => hat.id);
  assert.ok(everyone.length > MAX_MEMBERS, 'this test needs more experts than one huddle holds');
  service.start(chat, 'Review', everyone.slice(0, MAX_MEMBERS - 1));
  log.length = 0;
  const newcomers = everyone.slice(MAX_MEMBERS - 1, MAX_MEMBERS + 1).map((id) => `@${nameOf(id)}`);
  assert.throws(() => submission.submit(chat, newcomers.join(' ')));
  assert.equal(memberNames().length, MAX_MEMBERS - 1);
  assert.equal(log.length, 0);
});

test('a comment that names a member reaches it; one in a chat with no huddle reaches nobody', () => {
  const { chat, submission, service, artifacts, comments, log } = setup();
  const document = artifacts.create(chat, 'Brief', '# Pricing\n\nHigh.\n');
  const comment = comments.add(chat, document.id, { quote: 'High.', body: `@${first} check`, author: 'user' });
  submission.commentAdded(chat, comment.id, comment.body);
  assert.equal(log.length, 0);
  service.start(chat, 'Review', [PRESET_HATS[0].id, PRESET_HATS[1].id]);
  log.length = 0;
  submission.commentAdded(chat, comment.id, comment.body);
  assert.deepEqual(
    log.map((run) => run.to),
    [first]
  );
  assert.match(log[0].text, new RegExp(`comment thread #${comment.id}`));
});
