/**
 * What a chat's turns need from the person whose message starts them, which the core neither keeps nor looks at: a key lent for the
 * turn. The host that offers it (the server, for a person's own provider key) decides what it is and where it is held; the core says
 * when a chat takes it, and when the chat has no use for it any more.
 */
export interface ChatAccess {
  /**
   * The chat is about to do work for the caller, who is known to own it. Takes what the message being handled carries, if anything, or
   * from the chat whose turn started this one. Keeps what the chat already holds otherwise.
   */
  adopt(threadId: string): void;
  /** The chat has nothing running and nothing about to start by itself: let go of what it was given. */
  release(threadId: string): void;
  /** Why the chat's next turn cannot run, when what it was using is gone. Not set when it can, or never needed anything. */
  refusal(threadId: string): string | undefined;
}
