import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HuddleAddressing, type HuddleAddressingDeps } from '@mempengy/features/huddle/server/addressing';
import { PRESET_HATS } from '@mempengy/shared/features/huddle/common/hats';

/** A chat with no Huddle session running, where the user may be talking to one expert. */
function setup({ focusedHatId }: { focusedHatId?: string } = {}) {
  const calls: string[] = [];
  const addressing = new HuddleAddressing({
    service: {
      consult: (_threadId: string, hatId: string) => {
        calls.push(`consult ${hatId}`);

        return true;
      },
      start: (_threadId: string, _goal: string, hatIds: string[]) => void calls.push(`start ${hatIds.join()}`),
      clearFocus: () => void calls.push('clearFocus'),
      expectAnswer: () => undefined,
      focusOf: () => (focusedHatId ? { hatId: focusedHatId, name: focusedHatId } : null)
    } as unknown as HuddleAddressingDeps['service'],
    huddles: { active: () => undefined, members: () => [] },
    hatsOf: () => PRESET_HATS,
    personaName: () => 'Pengy',
    isEnabled: () => true
  });
  const send = (text: string) => {
    const message = { text, hasAttachments: false };
    const isForExpert = addressing.takeMessage('chat', message);
    if (!isForExpert) {
      addressing.beforeMessage('chat', message);
    }

    return isForExpert;
  };

  return { calls, send };
}

test('one expert named alone is asked, and answers the user', () => {
  const { calls, send } = setup();
  assert.equal(send('@Legal is this allowed?'), true);
  assert.deepEqual(calls, ['consult legal']);
});

test('a message that names the agent and an expert goes to the agent, and the expert is brought in', () => {
  const { calls, send } = setup();
  assert.equal(send('@Pengy ask @Legal about this'), false);
  assert.deepEqual(calls, ['clearFocus', 'start legal']);
});

test('naming the agent returns from the expert the user was talking to', () => {
  const { calls, send } = setup({ focusedHatId: 'legal' });
  assert.equal(send('@pengy what next?'), false);
  assert.deepEqual(calls, ['clearFocus']);
});
