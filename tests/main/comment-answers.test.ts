import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CommentAsks } from '@mempengy/core/comment-asks';
import { whatWasDone } from '@mempengy/features/huddle/server/run-hooks';
import { isHuddleLine } from '@mempengy/shared/features/huddle/common/lines';
import { loadedGroups } from '@mempengy/core/agent/tool-groups';
import { askedComment, askMessage } from '@mempengy/shared/comment-asks';
import type { Actor } from '@mempengy/shared/actor';
import type { Comment } from '@mempengy/shared/ipc';

const ask = askMessage({ id: 1, quote: 'High.', body: '@Pengy why?' });

async function answerIn(thread: { author: Actor; body: string }[]) {
  const posted: string[] = [];
  const stored = thread.map((entry, i) => ({ ...entry, id: i + 1, parentId: i ? 1 : null, quote: '' }) as Comment);
  const asks = new CommentAsks({
    comments: {
      list: async () => stored,
      add: async () => stored[0],
      delete: async () => {},
      reply: async (_threadId, _parentId, body) => {
        posted.push(body);

        return stored[0];
      }
    },
    submission: { canDeliver: () => true, deliver: () => 'sent' },
    hooks: { isInternalLine: isHuddleLine, describeWork: whatWasDone },
    personaName: () => 'Pengy',
    blocks: () => [
      { id: 1, kind: 'user', text: ask },
      { id: 2, kind: 'text', text: 'Because it costs money.', streaming: false }
    ]
  });
  await asks.turnEnded('chat', 'done');

  return posted;
}

test('an answer said only in the chat is put in the thread', async () => {
  assert.deepEqual(await answerIn([{ author: 'user', body: '@Pengy why?' }]), ['Because it costs money.']);
});

test('a thread the agent has answered gets nothing more', async () => {
  const thread = [
    { author: 'user' as Actor, body: '@Pengy why?' },
    { author: 'persona' as Actor, body: 'Done.' }
  ];
  assert.deepEqual(await answerIn(thread), []);
});

test('a request about a comment is told apart and brings the tool that answers it', async () => {
  assert.equal(askedComment(ask), 1);
  assert.equal(askedComment('why?'), null);
  assert.ok(loadedGroups([{ type: 'human', content: ask }]).has('documents'));
  assert.ok(!loadedGroups([{ type: 'human', content: 'why?' }]).has('documents'));
});
