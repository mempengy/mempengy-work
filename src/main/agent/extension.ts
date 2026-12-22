/**
 * What a feature adds to every agent, so the agent need not know the feature. What sets one chat's agent apart (a role) comes with its
 * run instead: see `RunOptions.role`.
 */
export interface AgentExtension {
  /** Added to a work chat's prompt when the chat has no role: how to use the feature's tools. Given the names of the tools the chat has. */
  promptNote?: (toolNames: ReadonlySet<string>) => string;
  /** Tools only a chat with a role is offered, and what any other chat that calls one is told. */
  roleOnlyTools?: { names: readonly string[]; instead: string };
  /** Asked before every model call of a chat: why it may not go ahead, or undefined when it may. */
  refusalFor?: (threadId: string) => string | undefined;
}
