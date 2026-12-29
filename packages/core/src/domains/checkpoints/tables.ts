export interface LgCheckpointsTable {
  thread: string;
  ns: string;
  id: string;
  checkpoint: Uint8Array;
  metadata: Uint8Array;
  parent: string | null;
  message_hashes: string | null;
}

export interface LgWritesTable {
  thread: string;
  ns: string;
  checkpoint_id: string;
  task_id: string;
  idx: number;
  channel: string;
  value: Uint8Array;
  path: string;
  message_hashes: string | null;
}

export interface LgMessagesTable {
  thread: string;
  hash: string;
  message: Uint8Array;
}

export interface CheckpointsTables {
  lg_checkpoints: LgCheckpointsTable;
  lg_writes: LgWritesTable;
  lg_messages: LgMessagesTable;
}
