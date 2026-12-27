import { randomUUID } from 'node:crypto';
import { createMiddleware, ToolMessage } from 'langchain';
import { textOf } from './messages';

/** The argument names a tool's schema declares, or null when that cannot be told (no schema, or one that accepts anything). */
export function knownArguments(schema: unknown): string[] | null {
  const shaped = schema as { shape?: unknown; properties?: unknown; additionalProperties?: unknown } | undefined;
  if (shaped?.shape && typeof shaped.shape === 'object') {
    return Object.keys(shaped.shape);
  }

  if (shaped?.properties && typeof shaped.properties === 'object' && shaped.additionalProperties !== true) {
    return Object.keys(shaped.properties);
  }

  return null;
}

/**
 * A tool's input schema drops any argument it does not declare, without a word: `find_files` called with `pattern` instead of `glob`
 * ran with no filter and listed every file. This says which arguments were dropped, so the model sees its mistake in the result.
 */
export function ignoredArguments() {
  return createMiddleware({
    name: 'ignoredArguments',
    wrapToolCall: async (request, handler) => {
      const result = await handler(request);
      try {
        const known = knownArguments((request as { tool?: { schema?: unknown } }).tool?.schema);
        const given = request.toolCall.args && typeof request.toolCall.args === 'object' ? Object.keys(request.toolCall.args as object) : [];
        const unknown = known ? given.filter((key) => !known.includes(key)) : [];
        if (!unknown.length || !(result instanceof ToolMessage)) {
          return result;
        }

        const note = `[Ignored unknown argument${unknown.length > 1 ? 's' : ''}: ${unknown.map((key) => `"${key}"`).join(', ')}. ${request.toolCall.name} takes: ${known!.join(', ') || 'no arguments'}.]`;

        return new ToolMessage({
          content: `${textOf(result.content)}\n\n${note}`,
          tool_call_id: result.tool_call_id ?? request.toolCall.id ?? randomUUID(),
          name: result.name,
          status: result.status
        });
      } catch {
        return result;
      }
    }
  });
}
