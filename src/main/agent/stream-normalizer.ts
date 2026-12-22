import { partialString } from '../../shared/partial';
import type { AgentEvent, ToolCall } from '../../shared/events';
import { messageKind, reasoningOf, textOf } from './messages';
import { SUMMARY_TAG, summaryText } from './summaries';

export type Emit = (e: AgentEvent) => void;

/** One piece of a LangGraph stream: where it came from (empty: the main agent), what kind, and the data. */
export type StreamChunk = [string[], string, any];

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
  emit: Emit;
  /** A summary of older messages was just reported. */
  onCompacted?: (summary?: string) => void;
}

type PendingCall = {
  name: string;
  args: string;
  at: number;
  /** Characters of arguments written so far. */ chars: number;
  /** The first of them, enough to read an id from. */ head: string;
  sentAt: number;
};
type VisualArgs = { title?: string; root?: string; components?: unknown[]; data?: Record<string, unknown> };

/** The huddle tools that write a message, and which argument holds its words (and who it is for). */
const HUDDLE_WORDS: Record<string, { key: string; to?: string }> = {
  huddle_post: { key: 'text' },
  huddle_ask: { key: 'question', to: 'member' },
  huddle_reply: { key: 'text' }
};

/** How often a growing section is reported while its tool call is still being written. */
const DRAFT_EVERY_MS = 120;
/** How often the size of any tool call being written is reported. */
const TOOL_DRAFT_EVERY_MS = 500;
const HEAD_CHARS = 400;

/**
 * Turns LangGraph's streams (message chunks, state updates, task starts) into the AgentEvents the interface understands.
 * A `custom` chunk marks where a mid-run message joined.
 * One instance per run; what must outlive a run is kept in the chat's `ThreadStream`.
 */
export class StreamNormalizer {
  /** The run stopped to ask the user something. */
  interrupted = false;
  /** Tool-call arguments arrive in pieces. For artifact_section, the section text is forwarded as it grows. */
  private pending = new Map<number, PendingCall>();
  /** a2ui_show args by call id: when the call ends without error, the validated surface is shown in chat. */
  private visuals = new Map<string, VisualArgs>();

  constructor(private o: Options) {}

  accept([ns, mode, data]: StreamChunk) {
    if (mode === 'tasks') {
      return this.onTask(data);
    }

    if (mode === 'custom') {
      return data?.steered?.();
    }

    if (mode === 'messages') {
      return this.onMessage(ns, data);
    }

    this.onUpdates(ns, data);
  }

  /** The sub-agent's events carry a namespace like "tools:<task id>"; the "tasks" stream says which tool call that task was for. */
  private onTask(data: any) {
    const id = data?.id as string | undefined;
    const call = data?.input?.lg_tool_call?.id as string | undefined;
    if (data?.name === 'tools' && id && call) {
      this.o.thread.delegations.set(id, call);
    }
  }

  /** Which delegation an event belongs to, so parallel ones cannot be mixed up. */
  private origin(ns: string[]): { task?: string } {
    if (!ns.length) {
      return {};
    }

    return { task: this.o.thread.delegations.get(ns[ns.length - 1].split(':')[1] ?? '') };
  }

  // ---- "messages": the model writing ----

  private onMessage(ns: string[], data: any) {
    const [msg, meta] = data;
    // Only stream the model's own text, not tool outputs.
    if (messageKind(msg) !== 'ai') {
      return;
    }

    // The summary of older messages is written by the same model, tagged by streamSummaries.
    if ((meta?.tags as string[] | undefined)?.includes(SUMMARY_TAG)) {
      const t = textOf(msg.content);
      if (t) {
        this.o.emit({ type: 'summary_token', text: t });
      }

      return;
    }

    const thought = reasoningOf(msg);
    if (thought) {
      this.o.emit({ type: 'thought', ns, ...this.origin(ns), text: thought });
    }

    const t = textOf(msg.content);
    if (t) {
      this.o.emit({ type: 'token', ns, ...this.origin(ns), text: t });
    }

    if (!ns.length) {
      for (const c of (msg.tool_call_chunks ?? []) as { name?: string; args?: string; index?: number }[]) {
        this.onCallChunk(c);
      }
    }
  }

  /** A piece of a tool call the model is writing. Only the main agent's section drafts are followed. */
  private onCallChunk(c: { name?: string; args?: string; index?: number }) {
    const k = c.index ?? 0;
    if (c.name) {
      this.pending.set(k, { name: c.name, args: '', at: 0, chars: 0, head: '', sentAt: 0 });
      // A huddle member starts a message: the floor can show it is typing before the first word.
      if (HUDDLE_WORDS[c.name]) {
        this.o.emit({ type: 'huddle_draft', text: '' });
      } else {
        this.draftTool(this.pending.get(k)!, true);
      }
    }

    const cur = this.pending.get(k);
    if (!cur) {
      return;
    }

    const piece = c.args ?? '';
    cur.chars += piece.length;
    if (cur.head.length < HEAD_CHARS) {
      cur.head = (cur.head + piece).slice(0, HEAD_CHARS);
    }

    if (!HUDDLE_WORDS[cur.name]) {
      this.draftTool(cur);
    }

    const words = HUDDLE_WORDS[cur.name];
    if (words) {
      return this.onHuddleChunk(cur, words, c.args ?? '');
    }

    if (cur.name !== 'artifact_section') {
      return;
    }

    cur.args += c.args ?? '';
    const now = Date.now();
    if (now - cur.at < DRAFT_EVERY_MS) {
      return;
    }

    const heading = partialString(cur.args, 'heading');
    const body = partialString(cur.args, 'markdown');
    const idm = /"artifact_id"\s*:\s*(\d+)/.exec(cur.args);
    if (heading?.closed && body?.value) {
      cur.at = now;
      this.o.emit({ type: 'artifact_draft', artifactId: idm ? Number(idm[1]) : undefined, heading: heading.value, markdown: body.value });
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
    this.o.emit({ type: 'tool_draft', name: cur.name, chars: cur.chars, ...(id ? { artifactId: Number(id[1]) } : {}) });
  }

  /** The words of a huddle message grow as the model writes them; report them as they come, a little at a time. */
  private onHuddleChunk(cur: PendingCall, words: { key: string; to?: string }, piece: string) {
    cur.args += piece;
    const now = Date.now();
    if (now - cur.at < DRAFT_EVERY_MS) {
      return;
    }

    const text = partialString(cur.args, words.key);
    if (!text?.value) {
      return;
    }

    cur.at = now;
    const to = words.to ? partialString(cur.args, words.to)?.value : undefined;
    this.o.emit({ type: 'huddle_draft', text: text.value, ...(to ? { to } : {}) });
  }

  // ---- "updates": what changed in the agent's state ----

  private onUpdates(ns: string[], data: any) {
    for (const [node, upd] of Object.entries<any>(data ?? {})) {
      if (node === '__interrupt__') {
        this.onInterrupt(upd);
        continue;
      }

      if (upd?.todos) {
        this.o.emit({ type: 'todos', ...(ns.length ? { ns, ...this.origin(ns) } : {}), todos: upd.todos });
      }

      this.onCompaction(upd?._summarizationEvent);
      for (const m of upd?.messages ?? []) {
        const kind = messageKind(m);
        if (kind === 'ai') {
          this.onAiMessage(ns, m);
        } else if (kind === 'tool') {
          this.onToolMessage(ns, m);
        }
      }
    }
  }

  /** The run stopped: either to ask the user questions, or to have tool calls approved. */
  private onInterrupt(upd: any) {
    this.interrupted = true;
    const value = (upd as any[])[0]?.value;
    if (value?.kind === 'ask_user') {
      this.o.emit({ type: 'ask', callId: value.callId, questions: value.questions });

      return;
    }

    const reqs = value?.actionRequests ?? value?.action_requests ?? [];
    const cfgs = value?.reviewConfigs ?? value?.review_configs ?? [];
    this.o.emit({
      type: 'interrupt',
      requests: reqs.map((r: any, i: number): { call: ToolCall; allowed: string[]; description?: string } => {
        const desc = typeof r.description === 'string' ? r.description.trim() : '';
        const description = desc && !/^Tool execution requires approval\b/i.test(desc) ? desc : undefined;

        return {
          call: { id: r.id ?? r.name + i, name: r.name, args: r.args ?? r.arguments ?? {} },
          allowed: cfgs[i]?.allowedDecisions ?? cfgs[i]?.allowed_decisions ?? ['approve', 'reject'],
          description
        };
      })
    });
  }

  private onCompaction(ev: any) {
    if (!ev || ev.cutoffIndex === this.o.thread.lastCut) {
      return;
    }

    this.o.thread.lastCut = ev.cutoffIndex;
    const summary = summaryText(ev.summaryMessage);
    this.o.emit({ type: 'compacted', summary });
    this.o.onCompacted?.(summary);
  }

  /** The model finished a message: report its size, and announce each tool call it made. */
  private onAiMessage(ns: string[], m: any) {
    const used = m.usage_metadata?.input_tokens;
    if (!ns.length && typeof used === 'number') {
      this.o.emit({ type: 'usage', input: used, limit: this.o.limit });
    }

    for (const c of m.tool_calls ?? []) {
      if (this.o.thread.seenCalls.has(c.id)) {
        continue;
      }

      this.o.thread.seenCalls.add(c.id);
      this.o.emit({ type: 'tool_start', ns, ...this.origin(ns), call: { id: c.id, name: c.name, args: c.args } });
      if (c.name === 'a2ui_show') {
        this.visuals.set(c.id, c.args as VisualArgs);
      }
    }
  }

  /** A tool finished. A visual that was shown without error also goes to the chat as its surface. */
  private onToolMessage(ns: string[], m: any) {
    const out = textOf(m.content);
    // A small copy of a computer screenshot, to show beside the call.
    const thumbnail = m.name?.startsWith('computer_') ? m.artifact?.thumbnail : undefined;
    const image = typeof thumbnail === 'string' && thumbnail.startsWith('data:image/') ? { image: thumbnail } : {};
    const files = m.name?.startsWith('write_') && Array.isArray(m.artifact?.files) ? { files: m.artifact.files as string[] } : {};
    this.o.emit({ type: 'tool_end', ns, ...this.origin(ns), id: m.tool_call_id, name: m.name, output: out, error: m.status === 'error', ...image, ...files });
    // show_image and show_frame put what to draw beside their reply.
    const show = m.name?.startsWith('show_') ? m.artifact?.show : undefined;
    if (show) {
      this.o.emit({ type: 'show', ...(ns.length ? { ns, ...this.origin(ns) } : {}), show });
    }

    const vis = this.visuals.get(m.tool_call_id);
    if (!vis) {
      return;
    }

    this.visuals.delete(m.tool_call_id);
    if (out && !out.startsWith('Error:')) {
      const surface = JSON.stringify({ title: vis.title, root: vis.root, components: vis.components, data: vis.data });
      this.o.emit({ type: 'a2ui', ...(ns.length ? { ns, ...this.origin(ns) } : {}), surface });
    }
  }
}
