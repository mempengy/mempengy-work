/** A chat being copied. */
export interface Fork {
  from: string;
  to: string;
  /** The ids of the copied documents and comments, by the id of the original. */
  documents: Map<number, number>;
  comments: Map<number, number>;
  /** Copies a chat that belongs to the one being forked, with its transcript and saved state, and returns the copy's id. A fork that fails removes it again. */
  copyChat: (threadId: string, title: string) => Promise<string>;
}

/** How a feature that keeps something for a chat follows what happens to the chat. Every part is optional. */
export interface ThreadHooks {
  /** A chat is about to be deleted, and everything it has is still there. What fails here does not stop the deletion. */
  onDelete?: (threadId: string) => void | Promise<void>;
  /** The chats the feature made for this one. They are deleted with it. */
  ownedChats?: (threadId: string) => string[];
  /** The chat is gone and nothing runs in it any more. */
  onDeleted?: (threadId: string) => void | Promise<void>;
  /** The chat went back to an earlier point. `lastUserIndex` is the 0-based user message that is now its last one, -1 when it is empty. */
  onRewound?: (threadId: string, lastUserIndex: number) => void;
  /** The chat's transcript, saved state, documents and comments are copied: copy what the feature keeps. */
  onFork?: (fork: Fork) => void | Promise<void>;
}
