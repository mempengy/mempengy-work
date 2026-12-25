/** What the preview's stand-in agent plays for computer use: the request for access, and the work that follows once it is allowed. */
import type { AgentEvent, Decision } from '../../../src/shared/events';
import { stream } from '../../../src/renderer/src/dev/fake-stream';
import { computerSession } from '../window/state';

type Steps = [number, AgentEvent][];

/** Chats whose `computer demo` is waiting to be allowed. */
const waiting = new Set<string>();
const timers: Record<string, ReturnType<typeof setTimeout>[]> = {};

function playComputer(threadId: string, message: string): Steps {
  waiting.add(threadId);
  // "computer demo terminal" shows the card for a high-risk app.
  const args = /terminal/i.test(message)
    ? { reason: 'To run the build in Terminal.', apps: ['Terminal'], high_risk_apps: ['com.apple.Terminal'] }
    : { reason: 'To add the totals in Calculator.', apps: ['Calculator'] };
  const call = { id: 'c1', name: 'computer_request_access', args };

  return [
    [200, { type: 'run_start', threadId }],
    ...stream('I need to use Calculator. '),
    [300, { type: 'tool_start', ns: [], call }],
    [200, { type: 'interrupt', requests: [{ call, allowed: ['approve', 'edit', 'reject'] }] }],
    [50, { type: 'run_end', threadId, reason: 'interrupted' }]
  ];
}

/** The allowed `computer demo`: it holds the computer for a few seconds, looking at Calculator and clicking in it. */
function playWork(threadId: string): Steps {
  const screen =
    '<svg xmlns="http://www.w3.org/2000/svg" width="230" height="300"><rect width="230" height="300" rx="14" fill="#2b2b2e"/><text x="212" y="70" text-anchor="end" font-size="40" fill="#fff">12</text></svg>';
  const image = `data:image/svg+xml,${encodeURIComponent(screen)}`;
  const args = { app: 'com.apple.calculator', window: 42 };
  const work = (doing: string) => ({
    threadId,
    doing,
    window: { windowId: args.window, appName: 'Calculator', bundleId: args.app, isOnScreen: true }
  });
  computerSession.value = work('Looking at Calculator');
  timers[threadId] = [setTimeout(() => (computerSession.value = work('Clicking in Calculator')), 3000)];

  return [
    [800, { type: 'tool_end', ns: [], id: 'c1', name: 'computer_request_access', output: 'Allowed.' }],
    [
      100,
      {
        type: 'todos',
        todos: [
          { content: 'Open Calculator', status: 'completed' },
          { content: 'Add the totals', status: 'in_progress' }
        ]
      }
    ],
    [300, { type: 'tool_start', ns: [], call: { id: 'c2', name: 'computer_look', args } }],
    [800, { type: 'tool_end', ns: [], id: 'c2', name: 'computer_look', output: 'Screenshot 230×300.', image }],
    ...stream('I can see the keypad. Adding the totals now. '),
    [300, { type: 'tool_start', ns: [], call: { id: 'c3', name: 'computer_click', args } }],
    [5000, { type: 'tool_end', ns: [], id: 'c3', name: 'computer_click', output: 'Clicked.' }],
    ...stream('Calculator shows 12.'),
    [200, { type: 'run_end', threadId, reason: 'done' }]
  ];
}

export const computerDemos: [RegExp, (threadId: string, message: string) => Steps][] = [[/\bcomputer demo\b/i, playComputer]];

/** The answer to the access card of a `computer demo`: the work if it was allowed, nothing for any other card. */
export function answerComputerDemo(threadId: string, decisions: Decision[]): Steps | undefined {
  const isRejected = decisions.every((decision) => decision.type === 'reject');

  return waiting.delete(threadId) && !isRejected ? playWork(threadId) : undefined;
}

/** A run that ends lets go of the computer. */
export function endComputerDemo(threadId: string, event: AgentEvent) {
  if ((event.type === 'run_end' || event.type === 'error') && computerSession.value?.threadId === threadId) {
    timers[threadId]?.forEach(clearTimeout);
    computerSession.value = null;
  }
}
