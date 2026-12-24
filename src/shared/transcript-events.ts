/** What each event of a run does to the transcript it belongs to. Sub-agent routing is in `applyEvent`. */
import type { AgentEvent } from './events';
import type { Todo, TState } from './transcript';
import { addBlockId, addDivider, closeText, eachSub, haltRunning } from './transcript-blocks';

type EventOf<Type extends AgentEvent['type']> = Extract<AgentEvent, { type: Type }>;
/** Edits `state`, which is already a copy. */
type Handler<Event> = (state: TState, ev: Event, at: number) => void;

const startCompaction = (state: TState, at: number) => {
  state.compacting = true;
  state.compactingAt ??= at;
};

/** A compaction that did not finish leaves no block behind. */
const dropLiveCompaction = (state: TState) => {
  if (state.compacting) {
    state.blocks = state.blocks.filter((block) => !(block.kind === 'compacted' && (block.streaming || block.startedAt !== undefined)));
  }
};

const endRun = (state: TState) => {
  dropLiveCompaction(state);
  // A sub-agent's unfinished summary goes with the run too.
  eachSub(state, (sub) => {
    const ended = { ...sub };
    dropLiveCompaction(ended);

    return { ...ended, compacting: sub.compacting && false };
  });
  state.compacting = false;
  state.compactingAt = undefined;
  state.runStartedAt = undefined;
};

const applyCompacting: Handler<EventOf<'compacting'>> = (state, _, at) => {
  startCompaction(state, at);
  const last = state.blocks[state.blocks.length - 1];
  if (!(last?.kind === 'compacted' && last.streaming)) {
    closeText(state, at);
    state.blocks.push({ id: addBlockId(state), kind: 'compacted', streaming: true, startedAt: at });
  }
};

const applyThought: Handler<EventOf<'thought'>> = (state, ev, at) => {
  const last = state.blocks[state.blocks.length - 1];
  if (last?.kind === 'thought' && last.streaming) {
    last.text += ev.text;
  } else {
    closeText(state, at);
    state.blocks.push({ id: addBlockId(state), kind: 'thought', text: ev.text, streaming: true, startedAt: at });
  }
};

/** The model writes a tool call next, which can take minutes: that is not time it thought. */
const applyThoughtEnd: Handler<EventOf<'thought_end'>> = (state, _, at) => {
  if (state.blocks[state.blocks.length - 1]?.kind === 'thought') {
    closeText(state, at);
  }
};

const applySummaryToken: Handler<EventOf<'summary_token'>> = (state, ev, at) => {
  startCompaction(state, at);
  const last = state.blocks[state.blocks.length - 1];
  if (last?.kind === 'compacted' && last.streaming) {
    if (last.summary || ev.text.trim()) {
      last.summary = (last.summary ?? '') + ev.text;
    }
  } else if (ev.text.trim()) {
    closeText(state, at);
    state.blocks.push({ id: addBlockId(state), kind: 'compacted', summary: ev.text, streaming: true, startedAt: state.compactingAt ?? at });
  }
};

const applyCompacted: Handler<EventOf<'compacted'>> = (state, ev, at) => {
  state.compacting = false;
  state.compactingAt = undefined;
  const live = [...state.blocks].reverse().find((block) => block.kind === 'compacted' && (block.streaming || block.startedAt !== undefined));
  if (live?.kind === 'compacted') {
    live.streaming = false;
    live.startedAt = undefined;
    live.summary = ev.summary ?? live.summary;
  } else {
    closeText(state, at);
    state.blocks.push({ id: addBlockId(state), kind: 'compacted', summary: ev.summary });
  }
};

const applyToken: Handler<EventOf<'token'>> = (state, ev, at) => {
  const last = state.blocks[state.blocks.length - 1];
  if (last?.kind === 'thought') {
    closeText(state, at);
  } // the answer starts: the thought is done

  if (last?.kind === 'text' && last.streaming) {
    last.text += ev.text;
  } else {
    state.blocks.push({ id: addBlockId(state), kind: 'text', text: ev.text, streaming: true, at, ...(state.inHuddle ? { inHuddle: true } : {}) });
  }
};

const applyToolStart: Handler<EventOf<'tool_start'>> = (state, ev, at) => {
  closeText(state, at);
  // Shown as the Plan card, the question card, the plan approval card and the visual card.
  if (['write_todos', 'ask_user', 'exit_plan', 'a2ui_show'].includes(ev.call.name)) {
    return;
  }

  if (state.blocks.some((block) => block.kind === 'tool' && block.callId === ev.call.id)) {
    return;
  } // replayed after resume

  state.blocks.push({
    id: addBlockId(state),
    kind: 'tool',
    callId: ev.call.id,
    name: ev.call.name,
    args: ev.call.args,
    state: 'running',
    sub: false,
    startedAt: at
  });
};

const applyToolEnd: Handler<EventOf<'tool_end'>> = (state, ev, at) => {
  const tool = state.blocks.find((block) => block.kind === 'tool' && block.callId === ev.id);
  if (tool?.kind === 'tool') {
    tool.state = ev.error ? 'error' : 'done';
    tool.endedAt = at;
    tool.output = ev.output;
    if (ev.image) {
      tool.image = ev.image;
    }
  }
};

/** A finished list is a record. Only the same list, perhaps with more on it, carries it on; anything else starts a new one. */
function isNewList(previous: Todo[], next: Todo[]): boolean {
  const isFinished = previous.every((todo) => todo.status === 'completed');

  return isFinished && !previous.every((todo) => next.some((other) => other.content === todo.content));
}

const applyTodos: Handler<EventOf<'todos'>> = (state, ev, at) => {
  const plan = [...state.blocks].reverse().find((block) => block.kind === 'plan');
  if (plan?.kind === 'plan' && !isNewList(plan.todos, ev.todos)) {
    plan.todos = ev.todos;
    plan.isCurrent = true;

    return;
  }

  closeText(state, at);
  // A list finished by this run stays where the work on it ended.
  settleTodos(state);
  state.blocks.push({ id: addBlockId(state), kind: 'plan', todos: ev.todos, isCurrent: true });
};

/** Leaves the to-do list at the end of the turn that wrote it, not where it was first written. */
function settleTodos(state: TState) {
  const i = state.blocks.findIndex((block) => block.kind === 'plan' && block.isCurrent);
  const plan = state.blocks[i];
  if (plan?.kind === 'plan') {
    state.blocks.splice(i, 1);
    state.blocks.push({ ...plan, isCurrent: false });
  }
}

const applyInterrupt: Handler<EventOf<'interrupt'>> = (state, ev, at) => {
  closeText(state, at);
  for (const request of ev.requests) {
    const tool = state.blocks.find((block) => block.kind === 'tool' && block.callId === request.call.id);
    if (tool?.kind === 'tool') {
      tool.state = 'waiting';
      tool.wait = { from: at };
    }

    // Approval for a tool a sub-agent wants to run: the question is asked here, and its trace shows the tool waiting.
    eachSub(state, (sub) => ({
      ...sub,
      blocks: sub.blocks.map((block) =>
        block.kind === 'tool' && block.callId === request.call.id ? { ...block, state: 'waiting' as const, wait: { from: at } } : block
      )
    }));
  }

  state.blocks.push({ id: addBlockId(state), kind: 'approval', requests: ev.requests, status: 'pending' });
  state.status = 'approval';
};

const applyAsk: Handler<EventOf<'ask'>> = (state, ev, at) => {
  closeText(state, at);
  if (!state.blocks.some((block) => block.kind === 'ask' && block.callId === ev.callId)) {
    state.blocks.push({ id: addBlockId(state), kind: 'ask', callId: ev.callId, questions: ev.questions, status: 'pending' });
  }

  state.status = 'approval'; // paused until the user answers
};

const applyAnswered: Handler<EventOf<'answered'>> = (state, ev) => {
  const ask = state.blocks.find((block) => block.kind === 'ask' && block.callId === ev.callId);
  if (ask?.kind === 'ask') {
    ask.answers = ev.answers;
    ask.status = ev.answers ? 'answered' : 'skipped';
  }

  state.status = 'running';
};

const decisionStatus = (decisions: EventOf<'decision'>['decisions']) => {
  if (decisions.every((decision) => decision.type === 'reject')) {
    return 'rejected';
  }

  return decisions.some((decision) => decision.type === 'edit') ? 'edited' : 'approved';
};

const applyDecision: Handler<EventOf<'decision'>> = (state, ev, at) => {
  const approval = [...state.blocks].reverse().find((block) => block.kind === 'approval');
  if (approval?.kind === 'approval') {
    approval.status = decisionStatus(ev.decisions);
  }

  for (const block of state.blocks) {
    if (block.kind === 'tool' && block.state === 'waiting') {
      block.state = 'running';
      if (block.wait) {
        block.wait = { ...block.wait, to: at };
      }
    }
  }

  eachSub(state, (sub) => ({
    ...sub,
    blocks: sub.blocks.map((block) =>
      block.kind === 'tool' && block.state === 'waiting' ? { ...block, state: 'running' as const, wait: block.wait && { ...block.wait, to: at } } : block
    )
  }));
  state.status = 'running';
};

const runEndStatus = (reason: EventOf<'run_end'>['reason']) => {
  if (reason === 'interrupted') {
    return 'approval';
  }

  return reason === 'stopped' ? 'stopped' : 'idle';
};

const applyRunEnd: Handler<EventOf<'run_end'>> = (state, ev, at) => {
  endRun(state);
  closeText(state, at);
  state.status = runEndStatus(ev.reason);
  if (ev.reason === 'stopped') {
    haltRunning(state, at, 'stopped');
  }

  // A run that paused for the user goes on, and the list stays with it.
  if (ev.reason !== 'interrupted') {
    settleTodos(state);
  }
};

const applyError: Handler<EventOf<'error'>> = (state, ev, at) => {
  endRun(state);
  haltRunning(state, at, 'error');
  settleTodos(state);
  state.blocks.push({ id: addBlockId(state), kind: 'error', message: ev.message });
  state.status = 'error';
};

/** Change the trace of one sub-agent, on a copy of it. */
const changeSub = (state: TState, task: string, change: (sub: TState) => void) => {
  const previous: TState = state.subs?.[task] ?? { blocks: [], status: 'idle', seq: 0 };
  const sub: TState = { ...previous, blocks: previous.blocks.map((block) => ({ ...block })) };
  change(sub);
  state.subs = { ...state.subs, [task]: sub };
};

const applySubMessage: Handler<EventOf<'sub_message'>> = (state, ev, at) => {
  changeSub(state, ev.task, (sub) => {
    closeText(sub, at);
    sub.blocks.push({ id: addBlockId(sub), kind: 'user', text: ev.text, at });
  });
};

const applySubModel: Handler<EventOf<'sub_model'>> = (state, ev) => {
  changeSub(state, ev.task, (sub) => {
    sub.model = ev.model;
  });
};

const applySubChecks: Handler<EventOf<'sub_checks'>> = (state, ev) => changeSub(state, ev.task, (sub) => void (sub.checks = ev.checks));

const applySubUsage: Handler<EventOf<'sub_usage'>> = (state, ev) => {
  changeSub(state, ev.task, (sub) => {
    sub.usage = { input: ev.input, limit: ev.limit };
  });
};

/** Events that are shown somewhere else than in the transcript. */
const ignore = () => {};

const HANDLERS: { [Type in AgentEvent['type']]: Handler<EventOf<Type>> } = {
  run_start: (state, _, at) => {
    state.status = 'running';
    state.runStartedAt = at;
  },
  model_change: (state, ev, at) => addDivider(state, at, { kind: 'model_change', from: ev.from, to: ev.to }),
  build_fallback: (state, ev, at) => addDivider(state, at, { kind: 'build_fallback', model: ev.model, fallback: ev.fallback }),
  wake: (state, ev, at) => {
    closeText(state, at);
    state.blocks.push({ id: addBlockId(state), kind: 'wake', finished: ev.finished });
    state.status = 'running';
    state.runStartedAt ??= at;
  },
  sub_message: applySubMessage,
  sub_model: applySubModel,
  sub_checks: applySubChecks,
  sub_usage: applySubUsage,
  usage: (state, ev) => {
    state.usage = { input: ev.input, limit: ev.limit };
  },
  compacting: applyCompacting,
  thought: applyThought,
  thought_end: applyThoughtEnd,
  summary_token: applySummaryToken,
  compacted: applyCompacted,
  token: applyToken,
  tool_start: applyToolStart,
  tool_end: applyToolEnd,
  todos: applyTodos,
  a2ui: (state, ev, at) => {
    closeText(state, at);
    state.blocks.push({ id: addBlockId(state), kind: 'a2ui', surface: ev.surface });
  },
  show: (state, ev, at) => {
    closeText(state, at);
    state.blocks.push({ id: addBlockId(state), kind: 'show', shown: ev.show });
  },
  interrupt: applyInterrupt,
  ask: applyAsk,
  answered: applyAnswered,
  decision: applyDecision,
  run_end: applyRunEnd,
  huddle_post: (state, ev, at) => {
    closeText(state, at);
    state.blocks.push({
      id: addBlockId(state),
      kind: 'huddle_post',
      from: ev.from,
      name: ev.name,
      text: ev.text,
      mentions: ev.mentions,
      messageId: ev.messageId,
      quote: ev.quote,
      answers: ev.answers
    });
  },
  huddle_roster: (state, ev, at) => {
    closeText(state, at);
    state.blocks.push({ id: addBlockId(state), kind: 'huddle_roster', change: ev.change, name: ev.name });
  },
  huddle_stopped: (state, ev, at) => {
    closeText(state, at);
    state.blocks.push({ id: addBlockId(state), kind: 'huddle_stopped', names: ev.names });
  },
  huddle_marker: (state, ev, at) => {
    closeText(state, at);
    state.inHuddle = ev.at === 'start';
    state.blocks.push({ id: addBlockId(state), kind: 'huddle_marker', at: ev.at, huddleId: ev.huddleId, goal: ev.goal, title: ev.title, ts: ev.ts });
  },
  turn_changes: (state, ev, at) => {
    closeText(state, at);
    state.blocks.push({ id: addBlockId(state), kind: 'changes', ...ev.changes });
  },
  error: applyError,
  model_status: ignore, // where the model call is, shown on the thinking row, not a block
  tool_draft: ignore, // a line under the transcript while the call is written, not a block
  message_draft: ignore, // the feature the chat's role belongs to shows it
  artifact_draft: ignore, // shown in the artifact editor, not in the transcript
  artifact_changed: ignore, // the artifact editor refreshes, not the transcript
  huddle_state: ignore, // the roster in the chat header, not the transcript
  huddle_replying: ignore, // the line above the composer, not the transcript
  huddle_draft: ignore, // a ghost message on the floor, not the transcript
  title: ignore // saved on the thread, not a transcript block
};

export function applyOwnEvent(state: TState, ev: AgentEvent, at: number): void {
  if (!Object.hasOwn(HANDLERS, ev.type)) {
    throw new Error(`Unhandled variant: ${JSON.stringify(ev)}`);
  }

  // The table is keyed by type, so the handler found takes this event.
  const handle = HANDLERS[ev.type] as Handler<AgentEvent>;
  handle(state, ev, at);
}
