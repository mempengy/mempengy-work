import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interruptFor } from '@mempengy/core/agent/permissions';
import { ComputerAccess, recordAccessAnswers, type AccessDeps } from '@mempengy/features/computer/server/access';
import { computerTools } from '@mempengy/features/computer/server/tools';
import { ControlLock } from '@mempengy/features/computer/server/guard';
import type { ComputerDriver } from '@mempengy/features/computer/server/driver';
import type { ComputerMode } from '@mempengy/shared/features/computer/common/rules';
import { computer } from '@mempengy/shared/features/computer/shared';
import { highRiskApps, REQUEST_ACCESS } from '@mempengy/shared/features/computer/common/rules';
import { drivesDesktop } from '@mempengy/shared/features/computer/common/desktop-control';

/** The names of the computer tools, as the agent has them. */
const COMPUTER_TOOLS = new Set(Object.keys(computer.tools ?? {}));

/** What the feature tells the approval check about a call to `computer_request_access`. */
const awaitsAnswerOf =
  (access: ComputerAccess) =>
  ({ tool, callId, args, threadId }: { tool: string; callId: string | undefined; args: Record<string, unknown>; threadId: string | undefined }) => {
    const isAsking = tool === REQUEST_ACCESS && access.needsCard(threadId, callId, highRiskApps(args.high_risk_apps));
    if (isAsking) {
      access.hold(threadId, callId);
    }

    return isAsking;
  };

function setup(mode: ComputerMode = 'ask') {
  const chats = new Set<string>();
  const apps = new Map<string, string[]>();
  let current = mode;
  const deps: AccessDeps = {
    mode: () => current,
    allowAlways: () => (current = 'always'),
    isAllowedInChat: (id) => chats.has(id),
    allowInChat: (id) => void chats.add(id),
    appsAllowedInChat: (id) => apps.get(id) ?? [],
    allowAppsInChat: (id, added) => void apps.set(id, [...(apps.get(id) ?? []), ...added]),
    worksAlone: (id) => id === 'worker'
  };

  return { access: new ComputerAccess(deps), mode: () => current };
}

test('a turn’s allowance ends with the turn, a chat’s stays, and always changes the setting', () => {
  const { access, mode } = setup();
  assert.equal(access.state('a'), 'ask');
  access.allow('a', 'turn');
  access.allow('b', 'chat');
  assert.deepEqual([access.state('a'), access.state('b'), access.state('c')], ['allowed', 'allowed', 'ask']);
  access.endTurn('a');
  access.endTurn('b');
  assert.deepEqual([access.state('a'), access.state('b')], ['ask', 'allowed']);
  access.allow('c', 'always');
  assert.equal(mode(), 'always');
  assert.equal(access.state('a'), 'allowed');
});

test('a denial holds until the turn ends, and never shows no card', () => {
  const { access } = setup();
  access.deny('a');
  assert.equal(access.state('a'), 'denied');
  assert.equal(access.needsCard('a', 'next'), false);
  access.endTurn('a');
  assert.equal(access.needsCard('a', 'next'), true);
  assert.equal(setup('never').access.needsCard('a', 'x'), false);
  assert.equal(access.needsCard('worker', 'x'), false);
});

test('the request waits for the user in every mode, and keeps its place once answered', () => {
  const { access } = setup();
  const request = { toolCall: { id: 'r1', name: 'computer_request_access', args: {} }, runtime: { configurable: { thread_id: 'a' } } };
  const review = interruptFor('auto', { offered: COMPUTER_TOOLS, awaitsAnswer: awaitsAnswerOf(access) }).computer_request_access;
  assert.equal(review.when?.(request), true);
  access.allow('a', 'turn');
  // The same call is picked again when the run resumes; a new one is not asked about.
  assert.equal(review.when?.(request), true);
  assert.equal(review.when?.({ ...request, toolCall: { ...request.toolCall, id: 'r2' } }), false);
});

test('the computer tools refuse until the chat is allowed', async () => {
  const { access } = setup();
  const driver: ComputerDriver = { apps: async () => [], windows: async () => [], call: async () => assert.fail('the desktop was reached') };
  const tools = computerTools({ driver, lock: new ControlLock(), worksAlone: () => false, ownPid: 1, access: (id) => access.state(id) });
  const run = (name: string, args: object = {}) =>
    (tools.find((tool) => tool.name === name) as unknown as { invoke: (input: unknown, config: unknown) => Promise<string> }).invoke(args, {
      configurable: { thread_id: 'a' }
    });
  assert.match(await run('computer_list'), /computer_request_access first/);
  access.deny('a');
  assert.match(await run('computer_request_access', { reason: 'x', apps: [] }), /did not allow/);
  access.allow('a', 'turn');
  assert.match(JSON.stringify(await run('computer_request_access', { reason: 'x', apps: [] })), /You may use the computer/);
  assert.match(await run('computer_list'), /No app/);
});

test('shell commands that drive other apps are recognised, and ordinary ones are not', () => {
  for (const command of [
    'screencapture -x shot.png',
    'cd /tmp && /usr/sbin/screencapture a.png',
    'osascript -e \'tell application "Notes" to activate\'',
    'osascript -e \'tell application "System Events" to keystroke "a"\'',
    'open -a Calculator',
    'open -g -a "Google Chrome"; sleep 1'
  ]) {
    assert.ok(drivesDesktop(command), command);
  }

  for (const command of [
    'open -a Preview report.pdf',
    'open https://example.com',
    'open .',
    'grep -rn screencapture src',
    'cat docs/osascript.md',
    'osascript -e \'display notification "done"\'',
    'npm run open'
  ]) {
    assert.ok(!drivesDesktop(command), command);
  }
});

const TERMINAL = 'com.apple.Terminal';
const CHROME = 'com.google.Chrome';

test('a high-risk app is asked about even when the computer is always allowed, and never for all chats', () => {
  const { access, mode } = setup('always');
  assert.equal(access.allowsApp('a', 'com.apple.calculator'), true);
  assert.equal(access.allowsApp('a', TERMINAL), false);
  assert.equal(access.needsCard('a', 'r1', [TERMINAL]), true);
  access.allow('a', 'turn', [TERMINAL]);
  assert.deepEqual([access.allowsApp('a', TERMINAL), access.allowsApp('a', CHROME), access.allowsApp('b', TERMINAL)], [true, false, false]);
  access.endTurn('a');
  assert.equal(access.allowsApp('a', TERMINAL), false);
  access.allow('a', 'chat', [CHROME]);
  access.endTurn('a');
  assert.equal(access.allowsApp('a', CHROME), true);
  access.allow('b', 'always', [TERMINAL]);
  access.endTurn('b');
  assert.equal(access.allowsApp('b', TERMINAL), false);
  assert.equal(mode(), 'always');
});

test('denying a high-risk app leaves the rest of the computer alone, and is not asked again that turn', () => {
  const { access } = setup();
  access.allow('a', 'turn');
  assert.equal(access.needsCard('a', 'r1', [TERMINAL]), true);
  access.deny('a', [TERMINAL]);
  assert.equal(access.state('a'), 'allowed');
  assert.equal(access.needsCard('a', 'r2', [TERMINAL]), false);
  access.endTurn('a');
  assert.equal(setup('never').access.needsCard('a', 'r3', [TERMINAL]), false);
});

test('a request naming a high-risk app waits for the user even when the computer is always allowed', () => {
  const { access } = setup('always');
  const review = interruptFor('auto', { offered: COMPUTER_TOOLS, awaitsAnswer: awaitsAnswerOf(access) }).computer_request_access;
  const ask = (id: string, args: object) =>
    review.when?.({ toolCall: { id, name: 'computer_request_access', args }, runtime: { configurable: { thread_id: 'a' } } });
  assert.equal(ask('r1', { apps: ['Calculator'] }), false);
  assert.equal(ask('r2', { high_risk_apps: [TERMINAL] }), true);
  recordAccessAnswers(access, {
    threadId: 'a',
    requests: [{ call: { id: 'r2', name: 'computer_request_access', args: { high_risk_apps: [TERMINAL] } } }],
    decisions: [{ type: 'approve', answer: { feature: 'computer', value: 'turn' } }]
  });
  assert.equal(access.allowsApp('a', TERMINAL), true);
});
