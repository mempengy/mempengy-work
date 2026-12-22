import { createMiddleware, HumanMessage, ToolMessage } from 'langchain';
import type { RunOptions } from '../../shared/events';

/**
 * Hands the model the messages the user sent while it was working, as soon as a round of tool calls finishes. A run with no
 * more tool calls gets none: they go out as the next message when it ends.
 */
export function steering() {
  return createMiddleware({
    name: 'steering',
    beforeModel: async (state, runtime) => {
      if (!ToolMessage.isInstance(state.messages.at(-1))) {
        return;
      }

      const { configurable, signal, writer } = runtime as unknown as {
        configurable?: { steer?: RunOptions['steer']; checkpoint_ns?: string };
        signal?: AbortSignal;
        writer?: (chunk: unknown) => void;
      };
      // A sub-agent's namespace is nested ("tools:…|…"): the user is talking to the main agent.
      if (!configurable?.steer || !writer || signal?.aborted || configurable.checkpoint_ns?.includes('|')) {
        return;
      }

      const waiting = await configurable.steer();
      if (!waiting.length) {
        return;
      }

      // Written to the stream, so the transcript gets each message after the tool results that came before it.
      for (const message of waiting) {
        writer({ steered: message.record });
      }

      // Marked, so it does not count as the start of a new run.
      return { messages: waiting.map((message) => new HumanMessage({ content: message.content as never, additional_kwargs: { steered: true } })) };
    }
  });
}
