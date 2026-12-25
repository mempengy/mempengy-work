import type { AgentEvent, AskAnswer, Decision } from '../../../shared/events';
import type { ThreadItem } from '../../../shared/ipc';
import type { SessionItem } from '../../../shared/session';
import { fromItems } from '../../../shared/transcript';
import { afterRun, clearQueue, dequeue, emptyQueue, enqueue, forChat, nextToSend, release, resume, take, type Queue } from '../../../shared/queue';
import type { Attachment } from '../../../shared/attachments';
import { onDelta, stateOf } from '../agent';
import { onBrowserEvent, workingTabs } from '../../../../contrib/browser/window/state';
import { computerSession } from '../../../../contrib/computer/window/state';
import { computerWaiting, demoSteps, stream } from './fake-demos';

// Stand-in for the main-process agent so the UI runs in a plain browser tab. Emits the same AgentEvents.
export const fakeItems: Record<string, ThreadItem[]> = {};
const timers: Record<string, ReturnType<typeof setTimeout>[]> = {};

const seqs: Record<string, number> = {};

/** What the main process would give: a chat's state and where it is in its sequence. */
export const fakeSnapshot = (threadId: string) => ({ state: { ...fromItems(fakeItems[threadId] ?? []), queue: queues[threadId] }, seq: seqs[threadId] ?? 0 });
const queues: Record<string, Queue> = {};

function deliver(threadId: string, item: Exclude<SessionItem, { kind: 'reset' }>) {
  const at = Date.now();
  // As in the main process, the roster and a message or call in the making are shown once and not kept.
  const transient = item.kind === 'event' && (item.event.type === 'tool_draft' || (item.event.type === 'feature' && !!item.event.isMoment));
  if (transient) {
    return onDelta({ threadId, seq: seqs[threadId] ?? 0, at, transient: true, item });
  }

  if (item.kind !== 'queue') {
    (fakeItems[threadId] ??= []).push(
      item.kind === 'user' ? { kind: 'user', text: item.text, attachments: item.attachments, at } : { kind: 'event', event: item.event, at }
    );
  }

  onDelta({ threadId, seq: (seqs[threadId] = (seqs[threadId] ?? 0) + 1), at, item });
}

const sendingNow: Record<string, string> = {};

/** As the browser would say: a tab is worked in from its first call until the run ends. */
function followBrowser(threadId: string, event: AgentEvent) {
  const isStart = event.type === 'tool_start' && event.call.name === 'browser_navigate';
  if (!isStart && !(event.type === 'run_end' && workingTabs.value[threadId])) {
    return;
  }

  onBrowserEvent({
    type: isStart ? 'working' : 'idle',
    id: 'demo',
    threadId,
    url: 'https://acme.com/pricing',
    title: 'Acme pricing',
    loading: false,
    canBack: false,
    canForward: false,
    busy: isStart,
    controlled: false
  });
}

function emit(threadId: string, event: AgentEvent) {
  followBrowser(threadId, event);
  deliver(threadId, { kind: 'event', event });
  // As in the real app, waiting messages join a run once a tool call has finished.
  if (event.type === 'tool_end' && !event.ns?.length && !queueOf(threadId).paused) {
    for (const message of forChat(queueOf(threadId))) {
      setQueue(threadId, dequeue(queueOf(threadId), message.id));
      deliver(threadId, { kind: 'user', text: message.text, attachments: message.attachments });
    }
  }

  if (event.type === 'run_end' || event.type === 'error') {
    if (computerSession.value?.threadId === threadId) {
      timers[`${threadId}:computer`]?.forEach(clearTimeout);
      computerSession.value = null;
    }

    drain(threadId);
  }
}

// The queue the main process would keep.
const queueOf = (id: string) => queues[id] ?? emptyQueue();

function setQueue(id: string, queue: Queue) {
  queues[id] = queue;
  deliver(id, { kind: 'queue', queue });
}

function sendTaken(id: string, qid: string) {
  const taken = take(queueOf(id), qid);
  if (!taken) {
    return false;
  }

  setQueue(id, taken.rest);
  fakeSend(id, taken.item.text);

  return true;
}

function drain(id: string, resumed = false) {
  const now = sendingNow[id];
  delete sendingNow[id];
  if (now && sendTaken(id, now)) {
    return;
  }

  const status = fakeSnapshot(id).state.status;
  const queue = resumed ? queueOf(id) : afterRun(queueOf(id), status);
  const next = nextToSend(queue, resumed && (status === 'stopped' || status === 'error') ? 'idle' : status);
  if (next || queue !== queueOf(id)) {
    setQueue(id, next ? next.rest : queue);
  }

  if (next) {
    fakeSend(id, next.item.text);
  }
}

export function fakeQueue(op: 'add' | 'remove' | 'clear' | 'resume' | 'sendNow', id: string, argument?: string, atts: Attachment[] = []): boolean {
  if (op === 'add') {
    const queue = enqueue(queueOf(id), { id: crypto.randomUUID(), text: argument ?? '', attachments: atts });
    if (queue) {
      setQueue(id, queue);
    }

    return !!queue;
  }

  if (op === 'remove') {
    setQueue(id, dequeue(queueOf(id), argument ?? ''));
  }

  if (op === 'sendNow') {
    // The window's live state: a snapshot rebuilt from the items reads an unfinished run as stopped.
    const { status } = stateOf(id);
    if (status === 'running' || status === 'approval') {
      sendingNow[id] = argument ?? '';
      fakeStop(id);
    } else {
      sendTaken(id, argument ?? '');
    }
  }

  if (op === 'clear') {
    setQueue(id, clearQueue());
  }

  if (op === 'resume') {
    setQueue(id, resume(queueOf(id)));
    drain(id, true);
  }

  return true;
}

/** How long a fake sub-agent takes to reach its next step. */
const SUBAGENT_STEP_MS = 4000;

export function fakeSteerSubagent(threadId: string, task: string, text: string): boolean {
  const queue = enqueue(queueOf(threadId), { id: crypto.randomUUID(), text, attachments: [], to: task });
  if (!queue) {
    return false;
  }

  setQueue(threadId, queue);
  const message = queue.items.at(-1)!;
  setTimeout(() => {
    const isWorking = stateOf(threadId).blocks.some((block) => block.kind === 'tool' && block.callId === task && block.state === 'running');
    if (isWorking && queueOf(threadId).items.some((item) => item.id === message.id)) {
      setQueue(threadId, dequeue(queueOf(threadId), message.id));
      emit(threadId, { type: 'sub_message', task, text });
    }
  }, SUBAGENT_STEP_MS);

  return true;
}

export function fakeRelease(threadId: string, id: string) {
  setQueue(threadId, release(queueOf(threadId), id));
  const { status } = stateOf(threadId);
  if (status !== 'running' && status !== 'approval') {
    sendTaken(threadId, id);
  }
}

function script(threadId: string, steps: [number, AgentEvent][]) {
  let elapsed = 0;
  timers[threadId] = steps.map(([dt, ev]) => setTimeout(() => emit(threadId, ev), (elapsed += dt)));
}

export function fakeSend(threadId: string, text: string) {
  deliver(threadId, { kind: 'user', text });
  script(threadId, demoSteps(threadId, text));
}

/** The allowed `computer demo`: it holds the computer for a few seconds, looking at Calculator and clicking in it. */
function playComputerWork(threadId: string) {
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
  timers[`${threadId}:computer`] = [setTimeout(() => (computerSession.value = work('Clicking in Calculator')), 3000)];
  script(threadId, [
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
  ]);
}

export function fakeResume(threadId: string, decisions: Decision[]) {
  emit(threadId, { type: 'decision', decisions });
  const rejected = decisions.every((decision) => decision.type === 'reject');
  emit(threadId, { type: 'run_start', threadId });
  if (computerWaiting.delete(threadId) && !rejected) {
    return playComputerWork(threadId);
  }

  const cmd = (decisions[0] as { args?: { command?: string } } | undefined)?.args?.command ?? 'python scripts/scrape.py --out research/vendors.csv';
  script(
    threadId,
    rejected
      ? [...stream("Understood, I won't run it. I'll summarize with what I have. "), [200, { type: 'run_end', threadId, reason: 'done' }]]
      : [
          [
            1200,
            {
              type: 'tool_end',
              ns: [],
              id: 'x1',
              name: 'execute',
              output: `$ ${cmd}\nWrote research/vendors.csv (12 rows)\n\n[Command succeeded with exit code 0]`
            }
          ],
          [
            100,
            {
              type: 'todos',
              todos: [
                { content: 'Gather pricing pages', status: 'completed' },
                { content: 'Summarize findings', status: 'completed' },
                { content: 'Scrape the remaining vendor', status: 'completed' }
              ]
            }
          ],
          ...stream(
            '## Summary\n\nThree vendors, **Initech** is the cheapest at `$15` per seat.\n\n| Vendor | Price |\n| --- | --- |\n| Acme | $18 |\n| Globex | $24 |\n| Initech | $15 |\n\n- Ran `scripts/scrape.py`\n- Wrote *research/vendors.csv*\n\n```sh\nhead -3 research/vendors.csv\n```\n\nSee [the docs](https://example.com) and <b>raw html stays text</b>. '
          ),
          [200, { type: 'run_end', threadId, reason: 'done' }]
        ]
  );
}

export function fakeAnswer(threadId: string, callId: string, answers: AskAnswer[] | null) {
  emit(threadId, { type: 'answered', callId, answers });
  emit(threadId, { type: 'run_start', threadId });
  script(threadId, [
    [300, { type: 'tool_end', ns: [], id: callId, name: 'ask_user', output: 'answered' }],
    ...stream(answers ? 'Thanks, writing it that way now. ' : "No problem, I'll use my best judgment. "),
    [200, { type: 'run_end', threadId, reason: 'done' }]
  ]);
}

export function fakeStop(threadId: string) {
  timers[threadId]?.forEach(clearTimeout);
  emit(threadId, { type: 'run_end', threadId, reason: 'stopped' });
}
