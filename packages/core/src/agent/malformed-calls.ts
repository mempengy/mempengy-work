import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createMiddleware, ToolMessage } from 'langchain';

/**
 * A model that has started to loop writes the same fragment over and over inside a tool call's arguments. Such a call is never what
 * was meant: it either fails the tool's schema, with the whole payload echoed back into the history, or it runs with garbage. This
 * refuses it before it runs, in a few lines, and shortens any error that would repeat the arguments back.
 */

/** Strings shorter than this are never judged: short text compresses badly whatever it says. */
const MIN_CHECKED_CHARACTERS = 8000;
/** A string whose compressed size is under this share of its size is a repeated fragment, not content. */
const MAX_COMPRESSED_SHARE = 0.015;
/** How much of an error message reaches the model: the head says what was wrong, the rest is usually the echoed arguments. */
const MAX_ERROR_CHARACTERS = 600;

/** The longest string in a value, with the name of the argument it was found under. */
function* stringsIn(value: unknown, path: string): Generator<{ path: string; text: string }> {
  if (typeof value === 'string') {
    yield { path, text: value };
  } else if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      yield* stringsIn(value[i], `${path}[${i}]`);
    }
  } else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      yield* stringsIn(inner, path ? `${path}.${key}` : key);
    }
  }
}

/** Whether a text is mostly one fragment repeated, the way a model that has lost the thread writes. */
export function isDegenerateText(text: string): boolean {
  if (text.length < MIN_CHECKED_CHARACTERS) {
    return false;
  }

  return deflateSync(Buffer.from(text, 'utf8')).byteLength / Buffer.byteLength(text, 'utf8') < MAX_COMPRESSED_SHARE;
}

/** The name of the first argument that holds degenerate text, if any. */
export function degenerateArgument(args: unknown): string | undefined {
  for (const { path, text } of stringsIn(args, '')) {
    if (isDegenerateText(text)) {
      return path || 'arguments';
    }
  }

  return undefined;
}

/** An error message cut to what helps the model fix its next call. */
export function shortenError(message: string): string {
  if (message.length <= MAX_ERROR_CHARACTERS) {
    return message;
  }

  return `${message.slice(0, MAX_ERROR_CHARACTERS)} … [${message.length - MAX_ERROR_CHARACTERS} more characters left out; the call's arguments are not repeated here]`;
}

/** Whether an error says the tool could not read the call's arguments. */
export function isUnparsedCall(message: string): boolean {
  return /did not match expected schema|^Error invoking tool/.test(message);
}

export function malformedCalls() {
  return createMiddleware({
    name: 'malformedCalls',
    wrapToolCall: async (request, handler) => {
      const { name, args, id } = request.toolCall;
      const argument = degenerateArgument(args);
      if (argument) {
        return new ToolMessage({
          content: `Refused: the "${argument}" argument of ${name} is one fragment repeated over and over, so the call was not run. Start again with a short, plain call: put only what the tool needs in each argument, and keep long text in a file the tool can read.`,
          tool_call_id: id ?? randomUUID(),
          name,
          status: 'error'
        });
      }

      try {
        return await handler(request);
      } catch (error) {
        // Only a call the tool could not parse is turned into a result. Any other throw (an approval or a question that pauses the run, a tool that fails on purpose) must reach the run as it is.
        if (!(error instanceof Error) || !isUnparsedCall(error.message)) {
          throw error;
        }

        return new ToolMessage({
          content: `Error: ${shortenError(error.message)}`,
          tool_call_id: id ?? randomUUID(),
          name,
          status: 'error'
        });
      }
    }
  });
}
