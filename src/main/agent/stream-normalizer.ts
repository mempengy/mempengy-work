import { DRAFT_EVERY_MS, HEAD_CHARS, TOOL_DRAFT_EVERY_MS } from './stream-payloads';
import type * as Payloads from './stream-payloads';
import { partialString } from '../../shared/partial';
import type { AgentEvent, RunRole, StreamedText, ToolCall } from '../../shared/events';
import { messageKind, reasoningOf, textOf } from './messages';
import { toolDraftEvent } from './tool-draft-event';
import { SilentFilter } from './silent';
import { SUMMARY_TAG, summaryText } from './summaries';
import { ThreadStream } from './thread-stream';

export type Emit = (e: AgentEvent) => void;

/** One piece of a LangGraph stream: where it came from (empty: the main agent), what kind, and the data. */
export type StreamChunk = [string[], string, unknown];
export { ThreadStream };

interface Options {
  /** The model's context window, reported with each usage figure. */
  limit: number;
  /** The window of a sub-agent's model. Without it, a sub-agent's usage is not reported. */
  limitOf?: (model: string) => number;
  thread: ThreadStream;
  /** The tools whose text is reported while it is written. */
  streamedText?: RunRole['streamedText'];
  emit: Emit;
  /** A summary of older messages was just reported. */
  onCompacted?: (summary?: string) => void;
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
  private pending = new Map<number, Payloads.PendingCall>();
  /** The call last reported as being written, until its message is complete. */
  private drafting?: Payloads.PendingCall;
  /** a2ui_show args by call id: when the call ends without error, the validated surface is shown in chat. */
  private visuals = new Map<string, Payloads.VisualArgs>();
  /** The agents (by namespace) whose latest words are a thought. */
  private thinking = new Set<string>();
  /** Keeps the marker for "nothing to say" out of the main agent's text. */
  private silentFilter = new SilentFilter();

  constructor(private options: Options) {}

  accept([ns, mode, payload]: StreamChunk) {
    if (mode === 'tasks') {
      return this.onTask(payload as Payloads.TaskPayload | undefined);
    }

    if (mode === 'custom') {
      return this.onCustom(ns, payload as Payloads.CustomPayload | undefined);
    }

    if (mode === 'messages') {
      return this.onMessage(ns, payload as Payloads.MessagePayload);
    }

    this.onUpdates(ns, payload as Record<string, Payloads.NodeUpdate> | undefined);
  }

  /** A mid-run message joining, or a sub-agent saying what it runs on or that it summarized. */
  private onCustom(ns: string[], payload: Payloads.CustomPayload | undefined) {
    payload?.steered?.();
    if (payload?.compacted) {
      this.options.emit({ type: 'compacted', ...this.whose(ns), summary: payload.compacted.summary });
    }

    if (payload?.subModel) {
      this.options.thread.subModels.set(payload.subModel.task, payload.subModel.model);
      this.options.emit({ type: 'sub_model', ...payload.subModel });
    }
  }

  /** The sub-agent's events carry a namespace like "tools:<task id>"; the "tasks" stream says which tool call that task was for. */
  private onTask(payload: Payloads.TaskPayload | undefined) {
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

  /** What marks an event as a sub-agent's. Nothing for the chat's own agent. */
  private whose(ns: string[]): { ns?: string[]; task?: string } {
    return ns.length ? { ns, ...this.origin(ns) } : {};
  }

  // ---- "messages": the model writing ----

  private onMessage(ns: string[], payload: Payloads.MessagePayload) {
    const [msg, meta] = payload;
    // Only stream the model's own text, not tool outputs.
    if (messageKind(msg) !== 'ai') {
      return;
    }

    // The summary of older messages is written by the same model, tagged by streamSummaries.
    if ((meta?.tags as string[] | undefined)?.includes(SUMMARY_TAG)) {
      const text = textOf(msg.content);
      if (text) {
        this.options.emit({ type: 'summary_token', ...this.whose(ns), text });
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
    this.finishDraft();
    const call: Payloads.PendingCall = { index: callIndex, name, args: '', at: 0, chars: 0, head: '', sentAt: 0 };
    this.pending.set(callIndex, call);
    // Whoever shows the message can say it is being typed before the first word.
    if (this.options.streamedText?.[name]) {
      this.options.emit({ type: 'message_draft', text: '' });
    } else {
      this.draftTool(call, true);
    }
  }

  /** The call before this one is whole, and stays in view until it runs: say what it is about if that came since the last report. */
  private finishDraft() {
    if (this.drafting) {
      this.draftTool(this.drafting, true);
      this.drafting = undefined;
    }
  }

  /** The section's text is forwarded as it grows, a little at a time. */
  private draftSection(cur: Payloads.PendingCall, piece: string) {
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
  private draftTool(cur: Payloads.PendingCall, first = false) {
    const now = Date.now();
    if (!first && now - cur.sentAt < TOOL_DRAFT_EVERY_MS) {
      return;
    }

    cur.sentAt = now;
    this.drafting = cur;
    this.options.emit(toolDraftEvent(cur));
  }

  /** The words of a message grow as the model writes them; report them as they come, a little at a time. */
  private draftMessage(cur: Payloads.PendingCall, fields: StreamedText, piece: string) {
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

  private onUpdates(ns: string[], payload: Record<string, Payloads.NodeUpdate> | undefined) {
    for (const [node, upd] of Object.entries(payload ?? {})) {
      if (node === '__interrupt__') {
        this.onInterrupt(upd);
        continue;
      }

      if (upd?.todos) {
        this.options.emit({ type: 'todos', ...(ns.length ? { ns, ...this.origin(ns) } : {}), todos: upd.todos });
      }

      if (!ns.length) {
        this.onCompaction(upd?._summarizationEvent); // a sub-agent says so itself: see `onCustom`
      }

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
    const value = (upd as { value?: Payloads.InterruptValue }[])[0]?.value;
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

  private reportSubUsage(ns: string[], input: number) {
    const { task = '' } = this.origin(ns);
    const model = this.options.thread.subModels.get(task);
    if (model && this.options.limitOf) {
      this.options.emit({ type: 'sub_usage', task, input, limit: this.options.limitOf(model) });
    }
  }

  private onCompaction(ev: Payloads.CompactionEvent | undefined) {
    if (!ev || ev.cutoffIndex === this.options.thread.lastCut) {
      return;
    }

    this.options.thread.lastCut = ev.cutoffIndex;
    const summary = summaryText(ev.summaryMessage);
    this.options.emit({ type: 'compacted', summary });
    this.options.onCompacted?.(summary);
  }

  /** The model finished a message: report its size, and announce each tool call it made. */
  private onAiMessage(ns: string[], message: Payloads.StateMessage) {
    if (!ns.length) {
      this.drafting = undefined;
      this.releaseText();
    }

    const used = message.usage_metadata?.input_tokens;
    if (!ns.length && typeof used === 'number') {
      this.options.emit({ type: 'usage', input: used, limit: this.options.limit });
    } else if (typeof used === 'number') {
      this.reportSubUsage(ns, used);
    }

    for (const call of message.tool_calls ?? []) {
      if (this.options.thread.seenCalls.has(call.id)) {
        continue;
      }

      this.options.thread.seenCalls.add(call.id);
      this.options.emit({ type: 'tool_start', ns, ...this.origin(ns), call: { id: call.id, name: call.name, args: call.args } });
      if (call.name === 'a2ui_show') {
        this.visuals.set(call.id, call.args as Payloads.VisualArgs);
      }
    }
  }

  /** A tool finished. A visual that was shown without error also goes to the chat as its surface. */
  private onToolMessage(ns: string[], message: Payloads.StateMessage) {
    if (this.options.thread.finishedCalls.has(message.tool_call_id)) {
      return;
    }

    this.options.thread.finishedCalls.add(message.tool_call_id);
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
  private emitShown(ns: string[], message: Payloads.StateMessage) {
    const show = message.name?.startsWith('show_') ? message.artifact?.show : undefined;
    if (show) {
      this.options.emit({ type: 'show', ...(ns.length ? { ns, ...this.origin(ns) } : {}), show });
    }
  }

  private emitVisual(ns: string[], message: Payloads.StateMessage, out: string) {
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
