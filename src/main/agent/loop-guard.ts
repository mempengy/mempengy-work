import { createHash, randomUUID } from 'node:crypto';
import { createMiddleware, ToolMessage } from 'langchain';
import type { ThreadMode } from '../../shared/events';
import { limitsOf, RUN_LIMITS, type RunLimits } from '../../shared/limits';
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

const hash = (s: string) => createHash('sha1').update(s).digest('hex');

/** The arguments as one string that does not depend on key order. */
function stable(v: unknown): string {
  if (Array.isArray(v)) {
    return `[${v.map(stable).join(',')}]`;
  }

  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }

  return JSON.stringify(v) ?? 'null';
}

const WARNING = (n: number) =>
  `[You have made this exact call ${n} times and got this exact result each time, with nothing changed in between. Doing it again will not help. Change something first (read different code, change the command, fix what the error says) or tell the user what is blocking you.]`;
const REFUSAL = (name: string, n: number) =>
  `Refused: ${name} was called ${n} times with these exact arguments and returned the same result each time, and nothing has changed since. Do not run it again. Say what is blocking you, or take a different approach.`;

/** Which calls are meant to be repeated, which ones change the project, and when to note and refuse: see `src/shared/limits.ts`. */
export function loopGuard(mode: ThreadMode = 'code', override: Partial<Pick<RunLimits, 'warnAt' | 'refuseAt'>> = {}) {
  const { warnAt, refuseAt } = { ...RUN_LIMITS[mode], ...override };
  const chats = new Map<string, Map<string, Seen>>();

  return createMiddleware({
    name: 'loopGuard',
    wrapToolCall: async (request, handler) => {
      const name = request.toolCall.name;
      const thread = String((request.runtime as { configurable?: { thread_id?: unknown } } | undefined)?.configurable?.thread_id ?? '');
      let seen = chats.get(thread);
      if (!seen) {
        chats.set(thread, (seen = new Map()));
      }

      const limits = limitsOf(name);
      const key = limits.repeat === 'free' ? '' : `${name}:${hash(stable(request.toolCall.args ?? {}))}`;
      if (key) {
        const before = seen.get(key);
        if (before && refuseAt !== null && before.count >= refuseAt) {
          return new ToolMessage({ content: REFUSAL(name, before.count), tool_call_id: request.toolCall.id ?? randomUUID(), name, status: 'error' });
        }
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

        if (!key) {
          return result;
        }

        const text = hash(textOf(result.content));
        const before = seen.get(key);
        const entry: Seen = before && before.result === text ? { result: text, count: before.count + 1 } : { result: text, count: 1 };
        seen.set(key, entry);
        // With no refusal the note is all the guard has, so it repeats on every identical result from the threshold on.
        if (refuseAt === null ? entry.count < warnAt : entry.count !== warnAt) {
          return result;
        }

        return new ToolMessage({
          content: `${textOf(result.content)}\n\n${WARNING(entry.count)}`,
          tool_call_id: result.tool_call_id,
          name: result.name,
          status: result.status
        });
      } catch {
        return result;
      }
    }
  });
}
