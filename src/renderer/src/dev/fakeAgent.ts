import type { AgentEvent, AskAnswer, Decision } from '../../../shared/events';
import type { ThreadItem } from '../../../shared/ipc';
import type { SessionItem } from '../../../shared/session';
import { fromItems } from '../../../shared/transcript';
import { afterRun, clearQueue, dequeue, emptyQueue, enqueue, nextToSend, resume, take, type Queue } from '../../../shared/queue';
import type { Attachment } from '../../../shared/attachments';
import { onDelta, stateOf } from '../agent';

// Stand-in for the main-process agent so the UI runs in a plain browser tab. Emits the same AgentEvents.
export const fakeItems: Record<string, ThreadItem[]> = {};
const timers: Record<string, ReturnType<typeof setTimeout>[]> = {};

const seqs: Record<string, number> = {};

/** What the main process would give: a chat's state and where it is in its sequence. */
export const fakeSnapshot = (threadId: string) => ({ state: { ...fromItems(fakeItems[threadId] ?? []), queue: queues[threadId] }, seq: seqs[threadId] ?? 0 });
const queues: Record<string, Queue> = {};

function deliver(threadId: string, item: Exclude<SessionItem, { kind: 'reset' }>) {
  const at = Date.now();
  // As in the main process, the roster and a message in the making are shown once and not kept.
  const transient = item.kind === 'event' && (item.event.type === 'huddle_state' || item.event.type === 'huddle_draft');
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

/** Chats whose `computer demo` is waiting to be allowed. */
const computerWaiting = new Set<string>();

const sendingNow: Record<string, string> = {};

function emit(threadId: string, event: AgentEvent) {
  deliver(threadId, { kind: 'event', event });
  // As in the real app, waiting messages join a run once a tool call has finished.
  if (event.type === 'tool_end' && !event.ns?.length && !queueOf(threadId).paused) {
    for (const m of queueOf(threadId).items) {
      setQueue(threadId, dequeue(queueOf(threadId), m.id));
      deliver(threadId, { kind: 'user', text: m.text, attachments: m.attachments });
    }
  }

  if (event.type === 'run_end' || event.type === 'error') {
    drain(threadId);
  }
}

// The queue the main process would keep.
const queueOf = (id: string) => queues[id] ?? emptyQueue();

function setQueue(id: string, q: Queue) {
  queues[id] = q;
  deliver(id, { kind: 'queue', queue: q });
}

function sendTaken(id: string, qid: string) {
  const t = take(queueOf(id), qid);
  if (!t) {
    return false;
  }

  setQueue(id, t.rest);
  fakeSend(id, t.item.text);

  return true;
}

function drain(id: string, resumed = false) {
  const now = sendingNow[id];
  delete sendingNow[id];
  if (now && sendTaken(id, now)) {
    return;
  }

  const status = fakeSnapshot(id).state.status;
  const q = resumed ? queueOf(id) : afterRun(queueOf(id), status);
  const n = nextToSend(q, resumed && (status === 'stopped' || status === 'error') ? 'idle' : status);
  if (n || q !== queueOf(id)) {
    setQueue(id, n ? n.rest : q);
  }

  if (n) {
    fakeSend(id, n.item.text);
  }
}

export function fakeQueue(op: 'add' | 'remove' | 'clear' | 'resume' | 'sendNow', id: string, a?: string, atts: Attachment[] = []): boolean {
  if (op === 'add') {
    const q = enqueue(queueOf(id), { id: crypto.randomUUID(), text: a ?? '', attachments: atts });
    if (q) {
      setQueue(id, q);
    }

    return !!q;
  }

  if (op === 'remove') {
    setQueue(id, dequeue(queueOf(id), a ?? ''));
  }

  if (op === 'sendNow') {
    // The window's live state: a snapshot rebuilt from the items reads an unfinished run as stopped.
    const { status } = stateOf(id);
    if (status === 'running' || status === 'approval') {
      sendingNow[id] = a ?? '';
      fakeStop(id);
    } else {
      sendTaken(id, a ?? '');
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

function script(threadId: string, steps: [number, AgentEvent][]) {
  let t = 0;
  timers[threadId] = steps.map(([dt, ev]) => setTimeout(() => emit(threadId, ev), (t += dt)));
}

const words = (s: string): AgentEvent[] => s.split(/(?<= )/).map((w) => ({ type: 'token', ns: [], text: w }));
const stream = (s: string): [number, AgentEvent][] => words(s).map((w, i) => [i === 0 ? 400 : 35, w]);

export function fakeSend(threadId: string, text: string) {
  deliver(threadId, { kind: 'user', text });
  if (/\bthink\b/i.test(text)) {
    const th = (s: string): [number, AgentEvent][] => s.split(/(?<= )/).map((w, i) => [i === 0 ? 300 : 45, { type: 'thought', ns: [], text: w }]);
    script(threadId, [
      [200, { type: 'run_start', threadId }],
      ...th(
        'The user wants a quick comparison. I should check the three options, weigh price against features, and keep the answer short. Pricing first: the free tier matters most for small teams, then integrations, then support. '
      ),
      ...stream('**Short answer:** pick the middle plan. It covers integrations without the enterprise price. '),
      [200, { type: 'run_end', threadId, reason: 'done' }]
    ]);

    return;
  }

  if (/\bhuddle demo\b/i.test(text)) {
    const member = (doing: string, status = 'running') => ({
      threadId: 'm1',
      hatId: 'critic',
      name: 'Critic',
      initials: 'Cr',
      color: 0,
      status,
      doing,
      avatar: { headwear: 'none', outfit: 'none' }
    });
    const cfo = (doing: string) => ({
      threadId: 'm2',
      hatId: 'cfo',
      name: 'CFO',
      initials: 'CF',
      color: 1,
      status: 'running',
      doing,
      avatar: { headwear: 'none', outfit: 'none' }
    });
    const state = (a: string, b: string, used: number): AgentEvent => ({
      type: 'huddle_state',
      huddle: {
        id: 'hd',
        threadId,
        goal: 'Tighten the pricing brief',
        status: 'running',
        usedTokens: used,
        budgetTokens: 400000,
        budgetReached: false,
        claims: [],
        members: [member(a), cfo(b)]
      } as never
    });
    const A = 'member:m1';
    const post =
      'The brief leans on **one survey**, so the 12% churn figure is thin:\n\n- no margin data behind it\n- the sample skews to enterprise\n\n@CFO can you check the `margin` assumption?';
    const draft = words(post).map((w, i): [number, AgentEvent] => [
      i === 0 ? 100 : 70,
      {
        type: 'huddle_draft',
        from: A,
        name: 'Critic',
        text: post
          .split(' ')
          .slice(0, i + 1)
          .join(' '),
        to: 'CFO'
      }
    ]);
    script(threadId, [
      [200, { type: 'run_start', threadId }],
      [100, { type: 'huddle_marker', at: 'start', huddleId: 'hd', goal: 'Tighten the pricing brief', ts: Date.now() - 360000 }],
      [100, state('reading "Pricing brief"', 'reading "Pricing brief"', 60000)],
      [1200, state('thinking', 'checking margins', 71000)],
      [900, { type: 'huddle_draft', from: A, name: 'Critic', text: '' }],
      [900, state('writing a post', 'checking margins', 78000)],
      ...draft,
      [250, { type: 'huddle_post', from: A, name: 'Critic', text: post, mentions: ['CFO'] }],
      [200, state('waiting on CFO', 'editing "Pricing brief"', 96000)],
      [500, { type: 'huddle_post', from: A, name: 'Critic', text: 'Also, the sample skews to enterprise accounts.', mentions: [] }],
      [
        900,
        {
          type: 'huddle_post',
          from: 'member:m2',
          name: 'CFO',
          text: 'Margins check out at 38%, but the churn input needs a second source. Full numbers in [[doc:1|Margin review]]. Critic, can you look at section 2?',
          mentions: ['Critic']
        }
      ],
      [400, { type: 'thought', ns: [], text: 'The Critic doubts the survey. I should look at the margin numbers before deciding. ' }],
      [500, { type: 'tool_start', ns: [], call: { id: 'hd1', name: 'artifact_read', args: { artifact_id: 1 } } }],
      [700, { type: 'tool_end', ns: [], id: 'hd1', name: 'artifact_read', output: 'Pricing brief, 4 sections' }],
      ...stream('Noted. I will wait for the CFO before changing the brief. '),
      [200, { type: 'huddle_marker', at: 'end', huddleId: 'hd', ts: Date.now() }],
      [1500, { type: 'run_end', threadId, reason: 'done' }]
    ]);

    return;
  }

  if (/\bsummarize demo\b/i.test(text)) {
    const sm = (s: string): [number, AgentEvent][] => s.split(/(?<= )/).map((w, i) => [i === 0 ? 400 : 40, { type: 'summary_token', text: w }]);
    const summary =
      'The user is comparing three calendar apps for a team. Decisions so far: audience is executives, format is a four-section brief, tone is concise. Open items: pricing table and a recommendation.';
    script(threadId, [
      [200, { type: 'run_start', threadId }],
      ...sm(summary),
      [300, { type: 'compacted', summary }],
      ...stream('Done. I kept the decisions and open items. '),
      [200, { type: 'run_end', threadId, reason: 'done' }]
    ]);

    return;
  }

  if (/\bdelegate demo\b/i.test(text)) {
    const sub = (task: string, ns: string, topic: string): [number, AgentEvent][] => {
      const call = { id: 'w-' + task, name: 'web_search', args: { query: topic + ' pricing 2026' } };

      return [
        [350, { type: 'thought', ns: [ns], task, text: `I should compare ${topic} on price first, then integrations. ` }],
        [250, { type: 'tool_start', ns: [ns], task, call }],
        [
          900,
          {
            type: 'tool_end',
            ns: [ns],
            task,
            id: call.id,
            name: call.name,
            output: `1. ${topic} plans and pricing\n   https://example.com/${task}\n2. ${topic} review`
          }
        ],
        ...words(`**${topic}**: the team plan is $18 per seat, with calendar sync and an API. `).map((w, i): [number, AgentEvent] => [
          i === 0 ? 300 : 30,
          { ...w, ns: [ns], task } as AgentEvent
        ])
      ];
    };

    const d = (id: string, topic: string) => ({
      id,
      name: 'task',
      args: { subagent_type: 'researcher', description: `Research ${topic}: pricing, integrations and support. Report three bullet points.` }
    });
    script(threadId, [
      [200, { type: 'run_start', threadId }],
      ...stream("I'll hand the research to two subagents. "),
      [200, { type: 'tool_start', ns: [], call: d('tA', 'Acme Calendar') }],
      [50, { type: 'tool_start', ns: [], call: d('tB', 'Cal Pro') }],
      ...sub('tA', 'tools:a', 'Acme Calendar'),
      ...sub('tB', 'tools:b', 'Cal Pro'),
      [200, { type: 'tool_end', ns: [], id: 'tA', name: 'task', output: '- $18 per seat\n- Slack and Zoom\n- Email support' }],
      [200, { type: 'tool_end', ns: [], id: 'tB', name: 'task', output: '- $22 per seat\n- Slack\n- 24/7 chat support' }],
      ...stream('Both are in. Acme is cheaper; Cal Pro has better support. '),
      [200, { type: 'run_end', threadId, reason: 'done' }]
    ]);

    return;
  }

  if (/\bcomputer demo\b/i.test(text)) {
    computerWaiting.add(threadId);
    const call = { id: 'c1', name: 'computer_look', args: { app: 'com.apple.calculator', window: 1 } };
    script(threadId, [
      [200, { type: 'run_start', threadId }],
      ...stream('I need to look at Calculator. '),
      [300, { type: 'tool_start', ns: [], call }],
      [200, { type: 'interrupt', requests: [{ call, allowed: ['approve', 'edit', 'reject'] }] }],
      [50, { type: 'run_end', threadId, reason: 'interrupted' }]
    ]);

    return;
  }

  if (/\bask me\b/i.test(text)) {
    script(threadId, [
      [200, { type: 'run_start', threadId }],
      ...stream('Two quick questions before I start. '),
      [300, { type: 'tool_start', ns: [], call: { id: 'q1', name: 'ask_user', args: {} } }],
      [
        100,
        {
          type: 'ask',
          callId: 'q1',
          questions: [
            {
              header: 'Audience',
              question: 'Who is this brief for?',
              multiSelect: false,
              options: [
                { label: 'Executives', description: 'Short, decision-focused' },
                { label: 'Engineers', description: 'Detailed and technical' },
                { label: 'Customers' }
              ]
            },
            { header: 'Name', question: 'What should the brief be called?', multiSelect: false, options: [], placeholder: 'e.g. Q4 pricing brief' },
            {
              header: 'Sections',
              question: 'Which sections should it include?',
              multiSelect: true,
              options: [{ label: 'Pricing' }, { label: 'Risks', description: 'What could go wrong' }, { label: 'Timeline' }, { label: 'Next steps' }]
            }
          ]
        }
      ],
      [50, { type: 'run_end', threadId, reason: 'interrupted' }]
    ]);

    return;
  }

  const todo = (a: string, b: string, c: string) => ({
    type: 'todos' as const,
    todos: [
      { content: 'Gather pricing pages', status: a as any },
      { content: 'Summarize findings', status: b as any },
      { content: 'Scrape the remaining vendor', status: c as any }
    ]
  });
  const nav = { id: 'n1', name: 'browser_navigate', args: { url: 'https://acme.com/pricing' } };
  const exec = { id: 'x1', name: 'execute', args: { command: 'python scripts/scrape.py --out research/vendors.csv' } };
  script(threadId, [
    [200, { type: 'run_start', threadId }],
    ...stream("I'll gather the pricing pages first, then summarize each vendor. "),
    [200, todo('in_progress', 'pending', 'pending')],
    [500, { type: 'tool_start', ns: [], call: nav }],
    [
      1400,
      {
        type: 'tool_end',
        ns: [],
        id: 'n1',
        name: nav.name,
        output: '<untrusted_page_content>\nURL: https://acme.com/pricing\n[ref_1] heading "Pricing"\n[ref_2] text "Team $18/seat/mo"\n</untrusted_page_content>'
      }
    ],
    [200, todo('completed', 'in_progress', 'pending')],
    ...stream('Acme charges $18 per seat. I need to scrape one more vendor, which needs a shell command. '),
    [300, { type: 'tool_start', ns: [], call: exec }],
    [200, { type: 'interrupt', requests: [{ call: exec, allowed: ['approve', 'edit', 'reject'] }] }],
    [50, { type: 'run_end', threadId, reason: 'interrupted' }]
  ]);
}

export function fakeResume(threadId: string, decisions: Decision[]) {
  emit(threadId, { type: 'decision', decisions });
  const rejected = decisions.every((d) => d.type === 'reject');
  emit(threadId, { type: 'run_start', threadId });
  if (computerWaiting.delete(threadId) && !rejected) {
    const screen =
      '<svg xmlns="http://www.w3.org/2000/svg" width="230" height="300"><rect width="230" height="300" rx="14" fill="#2b2b2e"/><text x="212" y="70" text-anchor="end" font-size="40" fill="#fff">12</text></svg>';
    script(threadId, [
      [
        800,
        { type: 'tool_end', ns: [], id: 'c1', name: 'computer_look', output: 'Screenshot 230×300.', image: `data:image/svg+xml,${encodeURIComponent(screen)}` }
      ],
      ...stream('Calculator shows 12.'),
      [200, { type: 'run_end', threadId, reason: 'done' }]
    ]);

    return;
  }

  const cmd = (decisions[0] as any)?.args?.command ?? 'python scripts/scrape.py --out research/vendors.csv';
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
