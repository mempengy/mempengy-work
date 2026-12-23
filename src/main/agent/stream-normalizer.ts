import type { TaskPayload, MessagePayload, StateMessage, NodeUpdate, CompactionEvent, InterruptValue } from './stream-payloads';
import { partialString } from '../../shared/partial';
import type { AgentEvent, RunRole, StreamedText, ToolCall } from '../../shared/events';
import { messageKind, reasoningOf, textOf } from './messages';
import { SilentFilter } from './silent';
import { SUMMARY_TAG, summaryText } from './summaries';

export type Emit = (e: AgentEvent) => void;

/** One piece of a LangGraph stream: where it came from (empty: the main agent), what kind, and the data. */
export type StreamChunk = [string[], string, unknown];

/**
 * What the stream of one chat remembers from run to run. A resumed run replays calls it already announced, and a sub-agent's
 * events only name their delegation through the "tasks" stream that came earlier.
 */
export class ThreadStream {
  /** Tool calls already announced, so a resume does not announce them again. */
  readonly seenCalls = new Set<string>();
  /** Sub-agent task id → the `task` tool call that started it. */
  readonly delegations = new Map<string, string>();
  /** The last compaction reported, so one summary is shown once. */
  lastCut?: number;
}

interface Options {
  /** The model's context window, reported with each usage figure. */
  limit: number;
  thread: ThreadStream;
  /** The tools whose text is reported while it is written. */
  streamedText?: RunRole['streamedText'];
  emit: Emit;
  /** A summary of older messages was just reported. */
  onCompacted?: (summary?: string) => void;
}

type CustomPayload = { steered?: () => void; subModel?: { task: string; model: string } };

type PendingCall = {
  name: string;
  args: string;
  at: number;
  /** Characters of arguments written so far. */ chars: number;
  /** The first of them, enough to read an id from. */ head: string;
  sentAt: number;
};
// oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
type VisualArgs = { title?: string; root?: string; components?: unknown[]; data?: Record<string, unknown> };

/** How often a growing section is reported while its tool call is still being written. */
const DRAFT_EVERY_MS = 120;
/** How often the size of any tool call being written is reported. */
const TOOL_DRAFT_EVERY_MS = 500;
const HEAD_CHARS = 400;
/** Arguments that name what a call is about, such as a file or a title. Reported once whole. */
const SUBJECT_ARGS = ['name', 'title', 'heading', 'file_path', 'path', 'url', 'app', 'key'];

/** The subject arguments a call has so far, from the start of its JSON. */
function subjectOf(head: string): Record<string, string> {
  const found = SUBJECT_ARGS.map((key) => [key, partialString(head, key)] as const);

  return Object.fromEntries(found.flatMap(([key, field]) => (field?.closed && field.value ? [[key, field.value]] : [])));
}

/**
 * Turns LangGraph's streams (message chunks, state updates, task starts) into the AgentEvents the interface understands.
 * A `custom` chunk marks where a mid-run message joined, or names the model a sub-agent runs on.
 * One instance per run; what must outlive a run is kept in the chat's `ThreadStream`.
 */
export class StreamNormalizer {
  /** The run stopped to ask the user something. */
  interrupted = false;
  /** Tool-call arguments arrive in pieces. For artifact_section, the section text is forwarded as it grows. */
  private pending = new Map<number, PendingCall>();
  /** a2ui_show args by call id: when the call ends without error, the validated surface is shown in chat. */
  private visuals = new Map<string, VisualArgs>();
  /** The agents (by namespace) whose latest words are a thought. */
  private thinking = new Set<string>();
  /** Keeps the marker for "nothing to say" out of the main agent's text. */
  private silentFilter = new SilentFilter();

  constructor(private options: Options) {}

  accept([ns, mode, payload]: StreamChunk) {
    if (mode === 'tasks') {
      return this.onTask(payload as TaskPayload | undefined);
    }

    if (mode === 'custom') {
      return this.onCustom(payload as CustomPayload | undefined);
    }

    if (mode === 'messages') {
      return this.onMessage(ns, payload as MessagePayload);
    }

    this.onUpdates(ns, payload as Record<string, NodeUpdate> | undefined);
  }

  /** A mid-run message joining, or a sub-agent saying what it runs on. */
  private onCustom(payload: CustomPayload | undefined) {
    payload?.steered?.();
    if (payload?.subModel) {
      this.options.emit({ type: 'sub_model', ...payload.subModel });
    }
  }

  /** The sub-agent's events carry a namespace like "tools:<task id>"; the "tasks" stream says which tool call that task was for. */
  private onTask(payload: TaskPayload | undefined) {
    const id = payload?.id;
    const call = payload?.input?.lg_tool_call?.id;
    if (payload?.name === 'tools' && id && call) {
      this.options.thread.delegations.set(id, call);
    }
  }

  /** Which delegation an event belongs to, so parallel ones cannot be mixed up. */
  private origin(ns: string[]): { task?: string } {
    if (!ns.length) {
      return {};
    }

    return { task: this.options.thread.delegations.get(ns[ns.length - 1].split(':')[1] ?? '') };
  }

  // ---- "messages": the model writing ----

  private onMessage(ns: string[], payload: MessagePayload) {
    const [msg, meta] = payload;
    // Only stream the model's own text, not tool outputs.
    if (messageKind(msg) !== 'ai') {
      return;
    }

    // The summary of older messages is written by the same model, tagged by streamSummaries.
    if ((meta?.tags as string[] | undefined)?.includes(SUMMARY_TAG)) {
      const text = textOf(msg.content);
      if (text) {
        this.options.emit({ type: 'summary_token', text });
      }

      return;
    }

    const thought = reasoningOf(msg);
    if (thought) {
      this.thinking.add(ns.join('/'));
      this.options.emit({ type: 'thought', ns, ...this.origin(ns), text: thought });
    }

    const written = textOf(msg.content);
    const text = ns.length ? written : this.silentFilter.push(written);
    if (text) {
      this.thinking.delete(ns.join('/'));
      this.options.emit({ type: 'token', ns, ...this.origin(ns), text });
    }

    const callChunks = (msg.tool_call_chunks ?? []) as { name?: string; args?: string; index?: number }[];
    if (callChunks.length && this.thinking.delete(ns.join('/'))) {
      this.options.emit({ type: 'thought_end', ns, ...this.origin(ns) });
    }

    if (!ns.length) {
      callChunks.forEach((chunk) => this.onCallChunk(chunk));
    }
  }

  /** The main agent's message is complete, or cut off: pass on the text held back in case it was the silent marker. */
  releaseText() {
    const text = this.silentFilter.end();
    if (text) {
      this.options.emit({ type: 'token', ns: [], text });
    }
  }

  /** A piece of a tool call the model is writing. Only the main agent's section drafts are followed. */
  private onCallChunk(chunk: { name?: string; args?: string; index?: number }) {
    const callIndex = chunk.index ?? 0;
    if (chunk.name) {
      this.startCall(callIndex, chunk.name);
    }

    const cur = this.pending.get(callIndex);
    if (!cur) {
      return;
    }

    const piece = chunk.args ?? '';
    cur.chars += piece.length;
    if (cur.head.length < HEAD_CHARS) {
      cur.head = (cur.head + piece).slice(0, HEAD_CHARS);
    }

    const fields = this.options.streamedText?.[cur.name];
    if (fields) {
      return this.draftMessage(cur, fields, piece);
    }

    this.draftTool(cur);
    if (cur.name === 'artifact_section') {
      this.draftSection(cur, piece);
    }
  }

  private startCall(callIndex: number, name: string) {
    const call: PendingCall = { name, args: '', at: 0, chars: 0, head: '', sentAt: 0 };
    this.pending.set(callIndex, call);
    // Whoever shows the message can say it is being typed before the first word.
    if (this.options.streamedText?.[name]) {
      this.options.emit({ type: 'message_draft', text: '' });
    } else {
      this.draftTool(call, true);
    }
  }

  /** The section's text is forwarded as it grows, a little at a time. */
  private draftSection(cur: PendingCall, piece: string) {
    cur.args += piece;
    const now = Date.now();
    if (now - cur.at < DRAFT_EVERY_MS) {
      return;
    }

    const heading = partialString(cur.args, 'heading');
    const body = partialString(cur.args, 'markdown');
    const idm = /"artifact_id"\s*:\s*(\d+)/.exec(cur.args);
    if (heading?.closed && body?.value) {
      cur.at = now;
      this.options.emit({ type: 'artifact_draft', artifactId: idm ? Number(idm[1]) : undefined, heading: heading.value, markdown: body.value });
    }
  }

  /** A tool call is being written, which can take minutes for a long document: say which one and how far it has got. */
  private draftTool(cur: PendingCall, first = false) {
    const now = Date.now();
    if (!first && now - cur.sentAt < TOOL_DRAFT_EVERY_MS) {
      return;
    }

    cur.sentAt = now;
    const id = /"artifact_id"\s*:\s*(\d+)/.exec(cur.head);
    const subject = subjectOf(cur.head);
    this.options.emit({
      type: 'tool_draft',
      name: cur.name,
      chars: cur.chars,
      ...(id ? { artifactId: Number(id[1]) } : {}),
      ...(Object.keys(subject).length ? { subject } : {})
    });
  }

  /** The words of a message grow as the model writes them; report them as they come, a little at a time. */
  private draftMessage(cur: PendingCall, fields: StreamedText, piece: string) {
    cur.args += piece;
    const now = Date.now();
    if (now - cur.at < DRAFT_EVERY_MS) {
      return;
    }

    const text = partialString(cur.args, fields.text);
    if (!text?.value) {
      return;
    }

    cur.at = now;
    const to = fields.to ? partialString(cur.args, fields.to)?.value : undefined;
    this.options.emit({ type: 'message_draft', text: text.value, ...(to ? { to } : {}) });
  }

  // ---- "updates": what changed in the agent's state ----

  private onUpdates(ns: string[], payload: Record<string, NodeUpdate> | undefined) {
    for (const [node, upd] of Object.entries(payload ?? {})) {
      if (node === '__interrupt__') {
        this.onInterrupt(upd);
        continue;
      }

      if (upd?.todos) {
        this.options.emit({ type: 'todos', ...(ns.length ? { ns, ...this.origin(ns) } : {}), todos: upd.todos });
      }

      this.onCompaction(upd?._summarizationEvent);
      for (const message of upd?.messages ?? []) {
        const kind = messageKind(message);
        if (kind === 'ai') {
          this.onAiMessage(ns, message);
        } else if (kind === 'tool') {
          this.onToolMessage(ns, message);
        }
      }
    }
  }

  /** The run stopped: either to ask the user questions, or to have tool calls approved. */
  private onInterrupt(upd: unknown) {
    this.interrupted = true;
    const value = (upd as { value?: InterruptValue }[])[0]?.value;
    if (value?.kind === 'ask_user') {
      this.options.emit({ type: 'ask', callId: value.callId, questions: value.questions });

      return;
    }

    const reqs = value?.actionRequests ?? value?.action_requests ?? [];
    const cfgs = value?.reviewConfigs ?? value?.review_configs ?? [];
    this.options.emit({
      type: 'interrupt',
      requests: reqs.map((request, i): { call: ToolCall; allowed: string[]; description?: string } => {
        const desc = typeof request.description === 'string' ? request.description.trim() : '';
        const description = desc && !/^Tool execution requires approval\b/i.test(desc) ? desc : undefined;

        return {
          call: { id: request.id ?? request.name + i, name: request.name, args: request.args ?? request.arguments ?? {} },
          allowed: cfgs[i]?.allowedDecisions ?? cfgs[i]?.allowed_decisions ?? ['approve', 'reject'],
          description
        };
      })
    });
  }

  private onCompaction(ev: CompactionEvent | undefined) {
    if (!ev || ev.cutoffIndex === this.options.thread.lastCut) {
      return;
    }

    this.options.thread.lastCut = ev.cutoffIndex;
    const summary = summaryText(ev.summaryMessage);
    this.options.emit({ type: 'compacted', summary });
    this.options.onCompacted?.(summary);
  }

  /** The model finished a message: report its size, and announce each tool call it made. */
  private onAiMessage(ns: string[], message: StateMessage) {
    if (!ns.length) {
      this.releaseText();
    }

    const used = message.usage_metadata?.input_tokens;
    if (!ns.length && typeof used === 'number') {
      this.options.emit({ type: 'usage', input: used, limit: this.options.limit });
    }

    for (const call of message.tool_calls ?? []) {
      if (this.options.thread.seenCalls.has(call.id)) {
        continue;
      }

      this.options.thread.seenCalls.add(call.id);
      this.options.emit({ type: 'tool_start', ns, ...this.origin(ns), call: { id: call.id, name: call.name, args: call.args } });
      if (call.name === 'a2ui_show') {
        this.visuals.set(call.id, call.args as VisualArgs);
      }
    }
  }

  /** A tool finished. A visual that was shown without error also goes to the chat as its surface. */
  private onToolMessage(ns: string[], message: StateMessage) {
    const out = textOf(message.content);
    // A small copy of a computer screenshot, to show beside the call.
    const thumbnail = /^(computer|browser)_/.test(message.name ?? '') ? message.artifact?.thumbnail : undefined;
    const image = typeof thumbnail === 'string' && thumbnail.startsWith('data:image/') ? { image: thumbnail } : {};
    const files = message.name?.startsWith('write_') && Array.isArray(message.artifact?.files) ? { files: message.artifact.files as string[] } : {};
    this.options.emit({
      type: 'tool_end',
      ns,
      ...this.origin(ns),
      id: message.tool_call_id,
      name: message.name!,
      output: out,
      error: message.status === 'error',
      ...image,
      ...files
    });
    this.emitShown(ns, message);
    this.emitVisual(ns, message, out);
  }

  /** show_image and show_frame put what to draw beside their reply. */
  private emitShown(ns: string[], message: StateMessage) {
    const show = message.name?.startsWith('show_') ? message.artifact?.show : undefined;
    if (show) {
      this.options.emit({ type: 'show', ...(ns.length ? { ns, ...this.origin(ns) } : {}), show });
    }
  }

  private emitVisual(ns: string[], message: StateMessage, out: string) {
    const vis = this.visuals.get(message.tool_call_id);
    if (!vis) {
      return;
    }

    this.visuals.delete(message.tool_call_id);
    if (out && !out.startsWith('Error:')) {
      // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
      const surface = JSON.stringify({ title: vis.title, root: vis.root, components: vis.components, data: vis.data });
      this.options.emit({ type: 'a2ui', ...(ns.length ? { ns, ...this.origin(ns) } : {}), surface });
    }
  }
}
