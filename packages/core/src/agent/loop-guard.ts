import { createHash, randomUUID } from 'node:crypto';
import { createMiddleware, ToolMessage } from 'langchain';
import type { ThreadMode } from '@mempengy/shared/events';
import { limitsOf, RUN_LIMITS, type RunLimits } from '@mempengy/shared/limits';
import { textOf } from './messages';

/**
 * A model that is stuck repeats itself: the same edit that cannot match, the same command with the same error, the same file read
 * again. Each try costs a model call with a full window. This watches for the exact same call giving the exact same result, with
 * nothing changed in between, and first says so in the result, then refuses to run it again.
 */

interface Seen {
  result: string;
  count: number;
}

const hash = (text: string) => createHash('sha1').update(text).digest('hex');

/** The arguments as one string that does not depend on key order. */
function stable(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stable).join(',')}]`;
  }

  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }

  return JSON.stringify(value) ?? 'null';
}

const WARNING = (count: number) =>
  `[You have made this exact call ${count} times and got this exact result each time, with nothing changed in between. Doing it again will not help. Change something first (read different code, change the command, fix what the error says) or tell the user what is blocking you.]`;
const REFUSAL = (name: string, count: number) =>
  `Refused: ${name} was called ${count} times with these exact arguments and returned the same result each time, and nothing has changed since. Do not run it again. Say what is blocking you, or take a different approach.`;

/** Counts an identical result, and adds the warning to it when one is due. */
function noteRepeat(seen: Map<string, Seen>, key: string, result: ToolMessage, { warnAt, refuseAt }: Pick<RunLimits, 'warnAt' | 'refuseAt'>): ToolMessage {
  const text = hash(textOf(result.content));
  const before = seen.get(key);
  const entry: Seen = before && before.result === text ? { result: text, count: before.count + 1 } : { result: text, count: 1 };
  seen.set(key, entry);
  // With no refusal the note is all the guard has, so it repeats on every identical result from the threshold on.
  if (refuseAt === null ? entry.count < warnAt : entry.count !== warnAt) {
    return result;
  }

  return new ToolMessage({
    content: `${textOf(result.content)}

${WARNING(entry.count)}`,
    tool_call_id: result.tool_call_id,
    name: result.name,
    status: result.status
  });
}

/** What makes two calls the same one; empty for a call that may repeat freely. */
const callKey = (name: string, args: unknown, limits: ReturnType<typeof limitsOf>) => (limits.repeat === 'free' ? '' : `${name}:${hash(stable(args ?? {}))}`);

function seenIn(chats: Map<string, Map<string, Seen>>, thread: string): Map<string, Seen> {
  const seen = chats.get(thread) ?? new Map<string, Seen>();
  chats.set(thread, seen);

  return seen;
}

/** Which calls are meant to be repeated, which ones change the project, and when to note and refuse: see `src/shared/limits.ts`. */
export function loopGuard(mode: ThreadMode = 'code', override: Partial<Pick<RunLimits, 'warnAt' | 'refuseAt'>> = {}) {
  const { warnAt, refuseAt } = { ...RUN_LIMITS[mode], ...override };
  const chats = new Map<string, Map<string, Seen>>();

  return createMiddleware({
    name: 'loopGuard',
    wrapToolCall: async (request, handler) => {
      const name = request.toolCall.name;
      const thread = String((request.runtime as { configurable?: { thread_id?: unknown } } | undefined)?.configurable?.thread_id ?? '');
      const seen = seenIn(chats, thread);
      const limits = limitsOf(name);
      const key = callKey(name, request.toolCall.args, limits);
      const before = key ? seen.get(key) : undefined;
      if (before && refuseAt !== null && before.count >= refuseAt) {
        return new ToolMessage({ content: REFUSAL(name, before.count), tool_call_id: request.toolCall.id ?? randomUUID(), name, status: 'error' });
      }

      const result = await handler(request);
      try {
        if (!(result instanceof ToolMessage)) {
          return result;
        }

        if (limits.changes && result.status !== 'error' && !/^Error/.test(textOf(result.content))) {
          seen.clear();

          return result;
        }

        return key ? noteRepeat(seen, key, result, { warnAt, refuseAt }) : result;
      } catch {
        return result;
      }
    }
  });
}
