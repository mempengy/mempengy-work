// A chat's saved graph state as it passes between the loop and the data.

/** A message kept apart from the rows that hold it, under a name made from its content. */
export interface StoredMessage {
  hash: string;
  message: Uint8Array;
}

export interface StoredCheckpoint {
  ns: string;
  id: string;
  parent: string | null;
  checkpoint: Uint8Array;
  metadata: Uint8Array;
  /** The messages left out of `checkpoint`, by hash. Null for a row written before messages were kept apart, which holds its own. */
  holds: string[] | null;
}

/** What a task of a step wrote, waiting for the next checkpoint. */
export interface StoredWrite {
  ns: string;
  checkpointId: string;
  taskId: string;
  /** Its place among the task's writes. */
  index: number;
  channel: string;
  value: Uint8Array;
  path: string;
  /** As `StoredCheckpoint.holds`, for `value`. */
  holds: string[] | null;
}

export interface CheckpointState {
  checkpoints: StoredCheckpoint[];
  writes: StoredWrite[];
  /** Every message those hold. */
  messages: StoredMessage[];
}

/**
 * What tells one state of a chat from another without loading it: a chat that was continued, rewound or cleared elsewhere answers
 * differently.
 */
export interface CheckpointHead {
  /** The newest checkpoint of the root graph, or null when there is none. */
  latest: string | null;
  /** How many checkpoints and writes are kept, in every namespace. */
  checkpoints: number;
  writes: number;
}

/** The messages a save named but neither sent nor found kept. Nothing was saved unless it is empty. */
export interface SaveMissing {
  missing: string[];
}

/** The saved graph state of chats. Every method finds only the caller's chats. */
export interface CheckpointData {
  load(threadId: string): Promise<CheckpointState>;
  head(threadId: string): Promise<CheckpointHead>;
  /**
   * Saves a checkpoint with the messages it holds that are not kept yet. Messages it holds and are neither sent nor kept are named, and
   * nothing is saved: send them too. Refused when the caller's run lost the chat.
   */
  save(threadId: string, checkpoint: StoredCheckpoint, messages: StoredMessage[]): Promise<SaveMissing>;
  /** As `save`, for the writes of a step. A write already kept stays, except one of the special ones (a negative `index`), which is replaced. */
  saveWrites(threadId: string, writes: StoredWrite[], messages: StoredMessage[]): Promise<SaveMissing>;
  /** Keeps those checkpoints of the root graph and their writes, and drops the rest with the messages only they held. */
  truncate(threadId: string, keep: string[]): Promise<void>;
  /** Copies to another chat: those checkpoints of the root graph, or with null everything. */
  copy(fromThreadId: string, toThreadId: string, keep: string[] | null): Promise<void>;
  delete(threadId: string): Promise<void>;
}
