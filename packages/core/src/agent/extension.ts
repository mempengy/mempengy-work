import type { AgentMiddleware } from 'langchain';

/** A tool call as it is judged before the user is asked about it. */
export interface ProposedCall {
  name: string;
  args: Record<string, unknown>;
  /** The names of all the tools the model called in the same step, this one included. */
  stepToolNames: readonly string[];
}

/** A tip added to the result of a shell command that one of a feature's tools does better. */
export interface ShellNudge {
  /** Lower case; the tip is given a few times per chat for each name. */
  name: string;
  /** Matches the start of a command of the line: `/^git\s+(status|diff)\b/`. */
  command: RegExp;
  tip: string;
}

/**
 * What a feature adds to every agent, so the agent need not know the feature. What sets one chat's agent apart (a role) comes with its
 * run instead: see `RunOptions.role`.
 */
export interface AgentExtension {
  /** Added to a work chat's prompt when the chat has no role: how to use the feature's tools. Given the names of the tools the chat has. */
  promptNote?: (toolNames: ReadonlySet<string>) => string;
  /** Tips for a shell command that a tool of the feature does better, given the names of the tools the chat has. Code chats only; they come before the core's own. */
  nudges?: (toolNames: ReadonlySet<string>) => ShellNudge[];
  /** Tools only a chat with a role is offered, and what any other chat that calls one is told. */
  roleOnlyTools?: { names: readonly string[]; instead: string };
  /** What the feature knows about the user, put with their standing instructions in every chat's prompt (personal notes). */
  aboutUser?: () => string;
  /** Like `promptNote`, but for a code chat too. */
  promptNoteInEveryMode?: (toolNames: ReadonlySet<string>) => string;
  /** Guards added to every agent that has these tools, in the lead's and in its helpers'. Given the names of the tools the chat has. */
  middleware?: (toolNames: ReadonlySet<string>) => AgentMiddleware[];
  /** Asked before every model call of a chat: why it may not go ahead, or undefined when it may. */
  refusalFor?: (threadId: string) => string | undefined;
  /**
   * Whether this call waits for an answer from the user that the feature takes itself, on a card of its own. Asked before each call of a
   * tool whose effect asks for one; the feature remembers which calls it showed a card for, since the question is asked again when the run resumes.
   */
  awaitsAnswer?: (call: { tool: string; callId: string | undefined; args: Record<string, unknown>; threadId: string | undefined }) => boolean;
  /** Whether the tool is certain to refuse this call, so the user is not asked to approve it. */
  isSureToFail?: (threadId: string, call: ProposedCall) => boolean;
}
