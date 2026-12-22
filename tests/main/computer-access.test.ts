import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interruptFor } from '../../src/main/agent/permissions';
import { ComputerAccess, type AccessDeps } from '../../src/main/computer/access';
import { computerTools } from '../../src/main/computer/tools';
import { ControlLock } from '../../src/main/computer/guard';
import type { ComputerDriver } from '../../src/main/computer/driver';
import type { ComputerMode } from '../../src/shared/computer';
import { drivesDesktop } from '../../src/shared/desktop-control';

function setup(mode: ComputerMode = 'ask') {
  const chats = new Set<string>();
  let current = mode;
  const deps: AccessDeps = {
    mode: () => current,
    allowAlways: () => (current = 'always'),
    isAllowedInChat: (id) => chats.has(id),
    allowInChat: (id) => void chats.add(id),
    isWorker: (id) => id === 'worker'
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
  const review = interruptFor('auto', { computer: true, computerAccess: access }).computer_request_access;
  assert.equal(review.when?.(request), true);
  access.allow('a', 'turn');
  // The same call is picked again when the run resumes; a new one is not asked about.
  assert.equal(review.when?.(request), true);
  assert.equal(review.when?.({ ...request, toolCall: { ...request.toolCall, id: 'r2' } }), false);
});

test('the computer tools refuse until the chat is allowed', async () => {
  const { access } = setup();
  const driver: ComputerDriver = { apps: async () => [], windows: async () => [], call: async () => assert.fail('the desktop was reached') };
  const tools = computerTools({ driver, lock: new ControlLock(), isWorker: () => false, ownPid: 1, access: (id) => access.state(id) });
  const run = (name: string, args: object = {}) =>
    (tools.find((tool) => tool.name === name) as unknown as { invoke: (input: unknown, config: unknown) => Promise<string> }).invoke(args, {
      configurable: { thread_id: 'a' }
    });
  assert.match(await run('computer_list'), /computer_request_access first/);
  access.deny('a');
  assert.match(await run('computer_request_access', { reason: 'x', apps: [] }), /did not allow/);
  access.allow('a', 'turn');
  assert.match(await run('computer_request_access', { reason: 'x', apps: [] }), /You may use the computer/);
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
