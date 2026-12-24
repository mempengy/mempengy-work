import { randomUUID } from 'node:crypto';
import { createMiddleware, ToolMessage } from 'langchain';
import { limitsOf } from '../../shared/limits';
import { effectOf } from '../../shared/policy';
import { KEEP_RECENT, MIN_CHARS } from './clear-results';
import { staleMessage } from './file-stamps';
import { textOf } from './messages';
import { inWorkspace } from './workspace-path';
import { foldersOf, rootFor } from './roots';

interface CallLike {
  id?: unknown;
  name?: unknown;
  args?: Record<string, unknown>;
}

interface MsgLike {
  _getType?: () => string;
  name?: unknown;
  status?: unknown;
  content?: unknown;
  tool_call_id?: unknown;
  tool_calls?: CallLike[];
}

const DEDUP_PREFIX = '[Unchanged since your recent read_file';

function readKey(args: Record<string, unknown> | undefined): string | null {
  const path = pathArgument(args);
  if (!path) {
    return null;
  }

  const off = typeof args?.offset === 'number' ? args.offset : '';
  const lim = typeof args?.limit === 'number' ? args.limit : '';

  return `${path.replace(/^\/+/, '')}\0${off}\0${lim}`;
}

/** The file a tool call names, under either argument name. */
function pathArgument(args: { file_path?: unknown; path?: unknown } | undefined): string {
  if (typeof args?.file_path === 'string') {
    return args.file_path;
  }

  return typeof args?.path === 'string' ? args.path : '';
}

/**
 * True when an identical `read_file` call already succeeded within the last `KEEP_RECENT` tool results (so it is still
 * verbatim in the model's context, never cleared by `clearOldResults`), and no mutating tool ran after it.
 */
export function hasRecentUnchangedRead(messages: readonly unknown[], args: Record<string, unknown>): boolean {
  const target = readKey(args);
  if (!target) {
    return false;
  }

  const callArgs = new Map<string, Record<string, unknown>>();
  const toolIndices: number[] = [];
  messages.forEach((raw, i) => {
    const message = raw as MsgLike | undefined;
    if (Array.isArray(message?.tool_calls)) {
      for (const call of message.tool_calls) {
        if (typeof call?.id === 'string' && call.args && typeof call.args === 'object') {
          callArgs.set(call.id, call.args);
        }
      }
    }

    if (message?._getType?.() === 'tool') {
      toolIndices.push(i);
    }
  });

  const recent = toolIndices.slice(-KEEP_RECENT);
  for (let i = recent.length - 1; i >= 0; i--) {
    const message = messages[recent[i]] as MsgLike;
    const name = String(message.name ?? '');
    // Any tool that can modify files invalidates earlier reads (bash may also modify files).
    if (limitsOf(name).changes || effectOf(name) === 'shell') {
      return false;
    }

    if (name !== 'read_file' || message.status === 'error') {
      continue;
    }

    const text = textOf(message.content);
    if (text.startsWith('[Earlier ') || text.startsWith(DEDUP_PREFIX) || /^Error/i.test(text)) {
      continue;
    }

    const id = typeof message.tool_call_id === 'string' ? message.tool_call_id : '';
    const prev = callArgs.get(id);
    if (prev && readKey(prev) === target) {
      return true;
    }
  }

  return false;
}

/** What a read of an artifact returned: the line that names it, and the text after the blank line. */
function splitArtifact(text: string): { id?: string; head: string; body: string } {
  const at = text.indexOf('\n\n');

  return { id: /^# artifact #(\d+) /.exec(text)?.[1], head: text.slice(0, at), body: at < 0 ? '' : text.slice(at + 2) };
}

interface ReadState {
  messages?: MsgLike[];
  /** Set once older messages were summarized: the model no longer sees those before the cut-off. */
  _summarizationEvent?: { cutoffIndex?: number };
}

/** The tool results the model still sees whole when this step's own results have joined them. */
function resultsInView({ messages = [], _summarizationEvent: summary }: ReadState): MsgLike[] {
  const seen = messages.slice(summary?.cutoffIndex ?? 0);
  const running = seen.filter((message) => message._getType?.() === 'ai').at(-1)?.tool_calls?.length ?? 1;

  return seen.filter((message) => message._getType?.() === 'tool').slice(-Math.max(1, KEEP_RECENT - running));
}

/**
 * An artifact read again while the same text is still in view: the text is left out. The artifact has been read by then, so an edit by
 * anyone since shows as a difference, and the first line (its version, who is editing it) is always the current one.
 */
export function withoutRepeatedText(result: ToolMessage, state: ReadState): ToolMessage {
  const { id, head, body } = splitArtifact(textOf(result.content));
  if (!id || body.length < MIN_CHARS) {
    return result;
  }

  const isInView = resultsInView(state).some((message) => {
    const earlier = message.name === 'artifact_read' ? splitArtifact(textOf(message.content)) : undefined;

    return earlier?.id === id && earlier.body === body;
  });

  return isInView
    ? new ToolMessage({
        content: `${head}\n\n[This text has not changed since your recent artifact_read of it. Refer to that earlier result.]`,
        tool_call_id: result.tool_call_id,
        name: result.name,
        status: result.status
      })
    : result;
}

interface ReadRequest {
  toolCall: { id?: string; args?: unknown };
  runtime: unknown;
  state: unknown;
}

/** The note that stands in for a `read_file` result the model still has, or undefined when the file must be read. */
function repeatedFileRead(request: ReadRequest): ToolMessage | undefined {
  const args = (request.toolCall.args ?? {}) as Record<string, unknown>;
  const cfg = (request.runtime as { configurable?: { workspace?: string; folders?: string[]; thread_id?: unknown } } | undefined)?.configurable;
  const workspace = cfg?.workspace;
  const shown = pathArgument(args);
  const messages = (request.state as { messages?: unknown[] } | undefined)?.messages;
  if (workspace && shown && Array.isArray(messages) && hasRecentUnchangedRead(messages, args)) {
    try {
      const at = rootFor(workspace, foldersOf({ configurable: cfg }), shown);
      const abs = inWorkspace(at.root, at.path);
      const thread = cfg?.thread_id ? String(cfg.thread_id) : '';
      if (staleMessage(abs, shown, thread) === null) {
        return new ToolMessage({
          content: `${DEDUP_PREFIX} of ${shown}. Refer to that earlier result instead of re-reading it.]`,
          tool_call_id: request.toolCall.id ?? randomUUID(),
          name: 'read_file',
          status: 'success'
        });
      }
    } catch {
      // Path outside workspace or unreadable: let the real tool handle it.
    }
  }

  return undefined;
}

/**
 * Skips redundant `read_file` calls when the exact same file range was already read in the recent uncapped window,
 * no mutating tool ran in between, and the file has not changed on disk. An artifact is read, and its text left out when it is the same.
 */
export function dedupeReads() {
  return createMiddleware({
    name: 'dedupeReads',
    wrapToolCall: async (request, handler) => {
      if (request.toolCall.name === 'artifact_read') {
        const result = await handler(request);

        return ToolMessage.isInstance(result) ? withoutRepeatedText(result, (request.state ?? {}) as ReadState) : result;
      }

      const repeated = request.toolCall.name === 'read_file' ? repeatedFileRead(request) : undefined;

      return repeated ?? handler(request);
    }
  });
}
