import { randomUUID } from 'node:crypto';
import { createMiddleware, ToolMessage } from 'langchain';
import { READ_ONLY_TOOLS } from '@mempengy/shared/policy';

/** What the reading helpers may use: the file readers and search, git reads, and the web for the researcher. Nothing that changes anything. */
export const READ_TOOLS = READ_ONLY_TOOLS;

/**
 * Limits a sub-agent to a list of tools. Sub-agents inherit the file and shell tools from the framework, so naming the tools it
 * should have is not enough: this hides every other tool from the model, and refuses a call to one anyway.
 */
export function onlyTools(allowed: readonly string[], limit = 'You can only read') {
  const ok = new Set(allowed);

  return createMiddleware({
    name: 'onlyTools',
    wrapModelCall: (request, handler) => handler({ ...request, tools: request.tools.filter((tool) => ok.has((tool as { name?: string }).name ?? '')) }),
    wrapToolCall: (request, handler) =>
      ok.has(request.toolCall.name)
        ? handler(request)
        : new ToolMessage({
            content: `${request.toolCall.name} is not available to you. ${limit}: ${allowed.join(', ')}.`,
            tool_call_id: request.toolCall.id ?? randomUUID(),
            name: request.toolCall.name,
            status: 'error'
          })
  });
}

/**
 * Hides tools from an agent and refuses a call to one anyway. Used to keep the framework's own `grep` and `glob` away from code chats:
 * `grep` matches plain text only (a regular expression finds nothing, with no error) and neither skips ignored folders, so they
 * return false "no matches" and thousands of lines from build output. `search` and `find_files` do the same job properly.
 */
export function withoutTools(hidden: readonly string[], instead: string, name = 'withoutTools') {
  const no = new Set(hidden);

  return createMiddleware({
    name,
    wrapModelCall: (request, handler) => handler({ ...request, tools: request.tools.filter((tool) => !no.has((tool as { name?: string }).name ?? '')) }),
    wrapToolCall: (request, handler) =>
      no.has(request.toolCall.name)
        ? new ToolMessage({
            content: `${request.toolCall.name} is not available here. ${instead}`,
            tool_call_id: request.toolCall.id ?? randomUUID(),
            name: request.toolCall.name,
            status: 'error'
          })
        : handler(request)
  });
}

/** Refuses a call to the builder in a chat that has none: a call made before Orchestrator was turned off is still waiting to run. */
export function withoutBuilder() {
  return createMiddleware({
    name: 'withoutBuilder',
    wrapToolCall: (request, handler) =>
      request.toolCall.name === 'task' && (request.toolCall.args as { subagent_type?: unknown } | undefined)?.subagent_type === 'builder'
        ? new ToolMessage({
            content:
              'There is no builder here any more: Orchestrator was turned off. Its work may be unfinished, so check the diff and finish the change yourself.',
            tool_call_id: request.toolCall.id ?? randomUUID(),
            name: request.toolCall.name,
            status: 'error'
          })
        : handler(request)
  });
}
