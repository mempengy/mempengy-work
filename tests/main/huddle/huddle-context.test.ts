import { toFeatureEvent } from '@mempengy/shared/features/huddle/common/events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentActor } from '@mempengy/shared/actor';
import type { ThreadItem } from '@mempengy/shared/ipc';
import { recentChatForExpert, recentChatForFacilitator } from '@mempengy/features/huddle/server/context';

const names = { user: 'Alex', persona: 'Pengy' };

const user = (text: string, opts: { quiet?: boolean; replyTo?: string } = {}): ThreadItem => ({
  kind: 'user',
  text,
  ...(opts.quiet ? { quiet: true } : {}),
  ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
  at: 1
});

const post = (threadId: string, name: string, text: string): ThreadItem => ({
  kind: 'event',
  event: toFeatureEvent({ type: 'huddle_post', from: agentActor(threadId), name, text, mentions: [] }),
  at: 1
});

const persona = (text: string): ThreadItem => ({
  kind: 'event',
  event: { type: 'token', ns: [], text },
  at: 1
});

const marker = (at: 'start' | 'end', huddleId = 'h1'): ThreadItem => ({
  kind: 'event',
  event: toFeatureEvent({ type: 'huddle_marker', at, huddleId, ts: 1 }),
  at: 1
});

test('expert B sees the post-huddle exchange with expert A since the huddle ended', () => {
  const items: ThreadItem[] = [
    marker('start', 'h1'),
    post('m-tax', 'Tax Law & Due Process', 'EU verdict: fails Art. 22 GDPR.'),
    post('m-comms', 'Crisis Comms & Trust', 'Trust verdict: letter-first contact.'),
    marker('end', 'h1'),
    persona('Final report is in [[doc:1|Report]].'),
    user('What about Indonesia, would the same verdict apply?', { quiet: true, replyTo: 'Tax Law & Due Process' }),
    post('m-tax', 'Tax Law & Due Process', 'Same practical verdict, different grounds — KUP and UU 27/2022 PDP Law.')
  ];

  const recent = recentChatForExpert(items, { memberThreadId: 'm-comms', memberName: 'Crisis Comms & Trust' }, names);
  assert.equal(
    recent,
    [
      '- Pengy: Final report is in [[doc:1|Report]].',
      '- Alex (to Tax Law & Due Process): What about Indonesia, would the same verdict apply?',
      '- Tax Law & Due Process: Same practical verdict, different grounds — KUP and UU 27/2022 PDP Law.'
    ].join('\n')
  );
});

test('consecutive turns with the same expert inject no duplicate context', () => {
  const items: ThreadItem[] = [
    marker('end', 'h1'),
    user('What about Indonesia?', { quiet: true, replyTo: 'Tax Law & Due Process' }),
    post('m-tax', 'Tax Law & Due Process', 'KUP and PDP Law apply.')
  ];

  assert.equal(recentChatForExpert(items, { memberThreadId: 'm-tax', memberName: 'Tax Law & Due Process' }, names), '');
});

test('switching back to expert A includes only expert B exchange since expert A last spoke', () => {
  const items: ThreadItem[] = [
    marker('end', 'h1'),
    user('What about Indonesia?', { quiet: true, replyTo: 'Tax Law & Due Process' }),
    post('m-tax', 'Tax Law & Due Process', 'KUP and PDP Law apply.'),
    user('@Crisis Comms & Trust what about from your perspective?', { quiet: true }),
    post('m-comms', 'Crisis Comms & Trust', 'In Indonesia, trust risk is even higher.')
  ];

  const recent = recentChatForExpert(items, { memberThreadId: 'm-tax', memberName: 'Tax Law & Due Process' }, names);
  assert.equal(
    recent,
    ['- Alex: @Crisis Comms & Trust what about from your perspective?', '- Crisis Comms & Trust: In Indonesia, trust risk is even higher.'].join('\n')
  );
});

test('an expert sees a user-to-facilitator pivot that happened since its last turn', () => {
  const items: ThreadItem[] = [
    marker('end', 'h1'),
    post('m-comms', 'Crisis Comms & Trust', 'EU trust summary.'),
    user('Actually, let us pivot the whole launch to Indonesia.'),
    persona('Got it — switching the brief to Indonesia.')
  ];

  const recent = recentChatForExpert(items, { memberThreadId: 'm-comms', memberName: 'Crisis Comms & Trust' }, names);
  assert.equal(recent, ['- Alex: Actually, let us pivot the whole launch to Indonesia.', '- Pengy: Got it — switching the brief to Indonesia.'].join('\n'));
});

test('a newly seated expert gets recent chat turns even without a prior huddle post', () => {
  const items: ThreadItem[] = [user('We are launching a tax tool in Indonesia.'), persona('Noted, focusing on Indonesia.')];

  const recent = recentChatForExpert(items, { memberThreadId: 'm-cfo', memberName: 'CFO' }, names);
  assert.equal(recent, ['- Alex: We are launching a tax tool in Indonesia.', '- Pengy: Noted, focusing on Indonesia.'].join('\n'));
});

test('active huddle catch-up respects blindRound until the expert has posted its first take', () => {
  const beforeFirstTake: ThreadItem[] = [
    marker('start', 'h1'),
    post('m-tax', 'Tax Law', 'EU take.'),
    user('@Tax Law what about Indonesia?', { quiet: true }),
    post('m-tax', 'Tax Law', 'Indonesia take.')
  ];

  assert.equal(
    recentChatForExpert(beforeFirstTake, { memberThreadId: 'm-comms', memberName: 'Crisis Comms', activeHuddleId: 'h1', blindRound: true }, names),
    ''
  );

  const afterFirstTake: ThreadItem[] = [
    marker('start', 'h1'),
    post('m-comms', 'Crisis Comms', 'My first take.'),
    user('@Tax Law what about Indonesia?', { quiet: true }),
    post('m-tax', 'Tax Law', 'Indonesia take.')
  ];

  assert.equal(
    recentChatForExpert(afterFirstTake, { memberThreadId: 'm-comms', memberName: 'Crisis Comms', activeHuddleId: 'h1', blindRound: true }, names),
    ['- Alex: @Tax Law what about Indonesia?', '- Tax Law: Indonesia take.'].join('\n')
  );
});

test('the [Huddle] lines that wake the facilitator are not quoted as the words of the user', () => {
  const notice = [
    '[Huddle] Organisation & Adoption Lead has finished (not shown in the chat): Organisation & Adoption stress test finished.',
    '[Huddle] You are the moderator. The [Huddle] messages above are updates for you, not requests for a reply.'
  ].join('\n\n');
  const items: ThreadItem[] = [
    marker('start', 'h1'),
    post('m-legal', 'Regulation Counsel', 'The ruling changes the rollout.'),
    post('m-org', 'Adoption Lead', 'Stress test is in the doc.'),
    user(notice)
  ];

  const recent = recentChatForExpert(items, { memberThreadId: 'm-legal', memberName: 'Regulation Counsel', activeHuddleId: 'h1' }, names);
  assert.equal(recent, '- Adoption Lead: Stress test is in the doc.');
});

test('facilitator catch-up collects quiet expert exchanges and skips the incoming user message', () => {
  const items: ThreadItem[] = [
    marker('end', 'h1'),
    persona('Final report is ready.'),
    user('What about Indonesia?', { quiet: true, replyTo: 'Tax Law' }),
    post('m-tax', 'Tax Law', 'KUP and PDP Law apply.'),
    // RunCoordinator appends the incoming normal user message before calling hooks.notes
    user('Add that Indonesia annex to the brief.')
  ];

  assert.equal(recentChatForFacilitator(items, names), ['- Alex (to Tax Law): What about Indonesia?', '- Tax Law: KUP and PDP Law apply.'].join('\n'));

  const afterFacilitatorReplied: ThreadItem[] = [...items, persona('Added the Indonesia annex.'), user('Now check Singapore.')];
  assert.equal(recentChatForFacilitator(afterFacilitatorReplied, names), '');
});

test('catch-up enforces turn and character caps, keeping the newest turns', () => {
  const items: ThreadItem[] = [
    marker('end', 'h1'),
    user('Turn 1', { quiet: true, replyTo: 'Tax Law' }),
    post('m-tax', 'Tax Law', 'Reply 1'),
    user('Turn 2', { quiet: true, replyTo: 'Tax Law' }),
    post('m-tax', 'Tax Law', 'Reply 2')
  ];

  assert.equal(
    recentChatForExpert(items, { memberThreadId: 'm-comms', memberName: 'Crisis Comms' }, names, { maxTurns: 2 }),
    ['- Alex (to Tax Law): Turn 2', '- Tax Law: Reply 2'].join('\n')
  );

  const longItems: ThreadItem[] = [marker('end', 'h1'), post('m-tax', 'Tax Law', 'A'.repeat(200))];
  const capped = recentChatForExpert(longItems, { memberThreadId: 'm-comms', memberName: 'Crisis Comms' }, names, { maxChars: 40 });
  assert.equal(capped.length, 40);
  assert.ok(capped.endsWith('…'));
});
