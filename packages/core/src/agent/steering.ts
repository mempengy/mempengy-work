import { currentChatId } from './file-stamps';
import { toolMessagesOf } from './messages';
import { summaryText } from './summaries';
import { createMiddleware, HumanMessage, ToolMessage } from 'langchain';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import { getConfig } from '@langchain/langgraph';
import type { RunOptions, Steer } from '@mempengy/shared/events';

type SteeringRuntime = {
  configurable?: { steer?: RunOptions['steer']; checkpoint_ns?: string };
  signal?: AbortSignal;
  writer?: (chunk: unknown) => void;
};

/** What each running sub-agent was sent, by chat and the id of its `task` call, until its report is back. */
// oxlint-disable-next-line user-scopes/no-module-state -- keyed by chat and call, and a chat has one owner.
const sentToSubagents = new Map<string, string[]>();

/** Call ids come from the model, and some models count from the same number in every chat: only with the chat's id is one unique. */
const sentKeyOf = (task: string) => `${currentChatId()}\0${task}`;

/** The id of the `task` call whose sub-agent this is, or undefined in the chat's own agent. */
const delegationId = () => getConfig().metadata?.lc_subagent_tool_call_id as string | undefined;

/** Writes each message to the stream, so it is recorded at its place, and returns them for the model. */
function hand(waiting: Steer[], writer: (chunk: unknown) => void) {
  for (const message of waiting) {
    writer({ steered: message.record });
  }

  // Marked, so it does not count as the start of a new run.
  return waiting.map((message) => new HumanMessage({ content: message.content as never, additional_kwargs: { steered: true } }));
}

/** The messages waiting for this sub-agent, handed over. Undefined when there are none, or outside a sub-agent. */
async function takeForSubagent(runtime: unknown): Promise<BaseMessage[] | undefined> {
  const { configurable, signal, writer } = runtime as SteeringRuntime;
  const task = delegationId();
  if (!task || !configurable?.steer || !writer || signal?.aborted) {
    return;
  }

  const waiting = await configurable.steer(task);
  if (!waiting.length) {
    return;
  }

  const key = sentKeyOf(task);
  sentToSubagents.set(key, [...(sentToSubagents.get(key) ?? []), ...waiting.map((message) => String(message.content))]);

  return hand(waiting, writer);
}

/**
 * What lets the user steer a sub-agent: before each of its model calls, and once more when it has given its answer (which
 * sends it back to the model), since no later run would pick the message up. Does nothing in the chat's own agent.
 * `model` is what the sub-agent runs on, reported once, when it starts.
 */
function subagentHooks(model: string | undefined) {
  return {
    beforeModel: async (state: { messages: BaseMessage[] }, runtime: unknown) => {
      const task = delegationId();
      if (task && model && !state.messages.some((message) => AIMessage.isInstance(message))) {
        (runtime as SteeringRuntime).writer?.({ subModel: { task, model } });
      }

      const messages = await takeForSubagent(runtime);

      return messages && { messages };
    },
    afterModel: {
      canJumpTo: ['model' as const],
      hook: async (state: { messages: BaseMessage[] }, runtime: unknown) => {
        const last = state.messages.at(-1);
        if (!AIMessage.isInstance(last) || last.tool_calls?.length) {
          return;
        }

        const messages = await takeForSubagent(runtime);

        return messages && { messages, jumpTo: 'model' as const };
      }
    }
  };
}

/** The sub-agent's steering, for a sub-agent that is given its own middleware. */
export function subagentSteering(model: string | undefined) {
  return createMiddleware({ name: 'subagentSteering', ...subagentHooks(model) });
}

/**
 * The same steering, carried by a middleware of the chat's agent. The `general-purpose` sub-agent takes none of the agent's
 * middleware, only replacements for those it has by the same name, so this is how it gets the hooks.
 */
export function withSubagentSteering<Middleware extends object>(middleware: Middleware, model: string | undefined): Middleware {
  return { ...middleware, ...subagentHooks(model) };
}

/**
 * Has a sub-agent say when it has summarized, with the summary. The stream's state updates carry that for the chat's own agent
 * only, so without this a sub-agent's summary would never finish on screen.
 */
export function withSubagentSummaryReport<Middleware extends { wrapModelCall?: (request: never, handler: never) => unknown }>(
  summarization: Middleware
): Middleware {
  const inner = summarization.wrapModelCall as ((request: unknown, handler: unknown) => unknown) | undefined;
  if (!inner) {
    return summarization;
  }

  return {
    ...summarization,
    wrapModelCall: async (request: { runtime?: unknown }, handler: unknown) => {
      const result = await inner.call(summarization, request, handler);
      const event = (result as { update?: { _summarizationEvent?: { summaryMessage?: unknown } } }).update?._summarizationEvent;
      if (event && delegationId()) {
        (request.runtime as SteeringRuntime | undefined)?.writer?.({ compacted: { summary: summaryText(event.summaryMessage) } });
      }

      return result;
    }
  };
}

/** Tells the chat's agent what the user said to a sub-agent, so it does not take the report for work gone astray. */
function noteSteering(result: unknown, sent: string[]) {
  const note = `While this helper ran, the user sent it these messages, so its report may reflect them:\n${sent.map((text) => `- ${text}`).join('\n')}`;
  for (const message of toolMessagesOf(result)) {
    message.content = typeof message.content === 'string' ? `${message.content}\n\n${note}` : [...message.content, { type: 'text' as const, text: note }];
  }
}

/**
 * Hands the model the messages the user sent while it was working, as soon as a round of tool calls finishes. A run with no
 * more tool calls gets none: they go out as the next message when it ends.
 */
export function steering() {
  return createMiddleware({
    name: 'steering',
    wrapToolCall: async (request, handler) => {
      const result = await handler(request);
      const id = request.toolCall.id;
      const key = id ? sentKeyOf(id) : undefined;
      const sent = key ? sentToSubagents.get(key) : undefined;
      if (request.toolCall.name === 'task' && key && sent) {
        sentToSubagents.delete(key);
        noteSteering(result, sent);
      }

      return result;
    },
    beforeModel: async (state, runtime) => {
      if (!ToolMessage.isInstance(state.messages.at(-1))) {
        return;
      }

      const { configurable, signal, writer } = runtime as unknown as SteeringRuntime;
      // A sub-agent's namespace is nested ("tools:…|…"): its messages come through its own hooks.
      if (!configurable?.steer || !writer || signal?.aborted || configurable.checkpoint_ns?.includes('|')) {
        return;
      }

      const waiting = await configurable.steer();
      if (!waiting.length) {
        return;
      }

      // Written to the stream, so the transcript gets each message after the tool results that came before it.
      return { messages: hand(waiting, writer) };
    }
  });
}
