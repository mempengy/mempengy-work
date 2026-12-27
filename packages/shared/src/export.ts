import type { ThreadItem } from './ipc';
import { copy } from '@mempengy/themes/active';

/** A file name made from a chat title: no path characters, never empty. */
export function exportFileName(title: string): string {
  const base = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);

  return `${base || 'chat'}.md`;
}

export interface ExportOptions {
  /** Add the assistant's own reasoning before each reply. */
  reasoning?: boolean;
  /** Log each tool call's input and output, instead of only its name. */
  toolCalls?: boolean;
}

/** A code fence longer than any run of backticks inside the text, so the text cannot close it early. */
function fenced(text: string, lang = ''): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);

  return `${fence}${lang}\n${text}\n${fence}`;
}

type ToolCall = { name: string; args: Record<string, unknown> };
type StreamEvent = Extract<ThreadItem, { kind: 'event' }>['event'];
type UserItem = Extract<ThreadItem, { kind: 'user' }>;

/** The assistant's turn as it is put together: what it said, what it is thinking and the tool calls not yet finished. */
function replyBuilder(out: string[], opts: ExportOptions) {
  let reply = '';
  let thought = '';
  // Tool logs are kept verbatim: they are swapped in after the blank-line cleanup below.
  const verbatim: string[] = [];
  const keep = (md: string) => `\u0000${verbatim.push(md) - 1}\u0000`;
  const pending = new Map<string, ToolCall>();
  const toolLog = (name: string, args: Record<string, unknown>, output?: string, failed?: boolean) =>
    keep(
      copy.system.transcript.toolCall(
        name,
        failed,
        fenced(JSON.stringify(args, null, 2), 'json'),
        output === undefined ? copy.system.transcript.noResult : fenced(output)
      )
    );
  // Reasoning streams in pieces; it is written out as one collapsible block once something else follows.
  const endThought = () => {
    if (thought.trim()) {
      reply += copy.system.transcript.reasoning(thought.trim());
    }

    thought = '';
  };

  const flush = () => {
    endThought();
    for (const [, call] of pending) {
      reply += `\n\n${toolLog(call.name, call.args)}\n\n`;
    }

    pending.clear();
    if (reply.trim()) {
      out.push(copy.system.transcript.assistant, '', reply.trim(), '');
    }

    reply = '';
  };

  /** What the assistant said or did. Sub-agent events are left out. */
  const addOutput = (e: StreamEvent) => {
    if (e.type === 'error') {
      reply += copy.system.transcript.error(e.message);
    } else if (e.type === 'token' && e.ns.length === 0) {
      reply += e.text;
    } else if (e.type === 'tool_start' && e.ns.length === 0) {
      if (opts.toolCalls) {
        pending.set(e.call.id, { name: e.call.name, args: e.call.args });
      } else {
        reply += copy.system.transcript.usedTool(e.call.name);
      }
    } else if (e.type === 'tool_end' && e.ns.length === 0 && opts.toolCalls) {
      const call = pending.get(e.id);
      pending.delete(e.id);
      reply += `\n\n${toolLog(e.name, call?.args ?? {}, e.output, e.error)}\n\n`;
    }
  };

  const add = (e: StreamEvent) => {
    if (e.type === 'thought') {
      if (opts.reasoning && e.ns.length === 0) {
        thought += e.text;
      }

      return;
    }

    endThought();
    addOutput(e);
  };

  const restore = (text: string) => text.replace(/\u0000(\d+)\u0000/g, (_m, i) => verbatim[Number(i)]!);

  return { add, flush, restore };
}

function addUserMessage(out: string[], item: UserItem) {
  out.push(copy.system.transcript.user, '', item.text.trim());
  if (item.attachments?.length) {
    out.push('', ...item.attachments.map((attachment) => copy.system.transcript.attachment(attachment.name)));
  }

  out.push('');
}

/** A saved chat as Markdown: user messages, the assistant's replies and a line for each tool it used. Sub-agent events are left out. `reasoning` adds the assistant's own reasoning; `toolCalls` logs each tool's input and output. */
export function threadToMarkdown(title: string, items: ThreadItem[], opts: ExportOptions = {}): string {
  const out: string[] = [`# ${title}`, ''];
  const reply = replyBuilder(out, opts);
  for (const item of items) {
    if (item.kind === 'user') {
      reply.flush();
      addUserMessage(out, item);
    } else {
      reply.add(item.event);
    }
  }

  reply.flush();
  const text = `${out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()}\n`;

  return reply.restore(text);
}
